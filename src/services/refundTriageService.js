import { supabase as defaultSupabase } from '../lib/supabaseClient';
import {
  isAiConfigured,
  fileToGenerativePart,
  callGeminiFlash,
  checkAndLogRateLimit,
} from './aiService';

function getLocalRefundKey(orderId) {
  return `zion_refund_triage_${orderId}`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    if (!file) {
      resolve('');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () =>
      resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

export async function evaluateRefundClaim(
  { orderId, clerkUserId, productName, userReason, damagePhotoFile },
  client = defaultSupabase
) {
  let evidenceImageUrl = '';

  if (damagePhotoFile) {
    const dataUrl = await readFileAsDataUrl(damagePhotoFile);
    evidenceImageUrl = dataUrl;

    if (client) {
      try {
        const ext = damagePhotoFile.name.split('.').pop() || 'jpg';
        const filePath = `Evidence_${orderId}_${Date.now()}.${ext}`;
        const { error: uploadError } = await client.storage
          .from('return-evidence')
          .upload(filePath, damagePhotoFile, { cacheControl: '3600' });

        if (!uploadError) {
          const { data } = client.storage
            .from('return-evidence')
            .getPublicUrl(filePath);
          if (data?.publicUrl) {
            evidenceImageUrl = data.publicUrl;
          }
        }
      } catch {
        // Keep dataUrl fallback if storage bucket isn't migrated yet
      }
    }
  }

  let visionAnalysis = null;

  if (isAiConfigured && damagePhotoFile) {
    try {
      await checkAndLogRateLimit(clerkUserId || 'guest', 'refund_triage', 8, client);
      const imagePart = await fileToGenerativePart(damagePhotoFile);
      const triagePrompt = `You are an automated e-commerce returns and quality-control inspector for ZION Atelier Privé.
Product ordered: "${productName || 'Atelier Garment'}"
Customer's stated reason for return/refund: "${userReason}"

Inspect the uploaded photo and return a JSON object with:
- "isRelevantProduct": boolean (true if the photo shows apparel, footwear, packaging, or accessories consistent with the order)
- "damageVisible": boolean (true if a defect, tear, stain, wrong size tag, or packaging damage is visible)
- "confidenceScore": number between 0.00 and 1.00
- "assessmentNotes": 1 concise sentence explaining what you see in the photo for the admin audit log`;

      visionAnalysis = await callGeminiFlash({
        prompt: triagePrompt,
        imageParts: [imagePart],
        responseMimeType: 'application/json',
        feature: 'refund_triage',
        client,
      });
    } catch (err) {
      console.warn('Gemini Refund Vision fallback:', err?.message);
    }
  }

  // Fail-closed security guardrail: NEVER auto-approve when AI verification is unavailable
  if (!visionAnalysis) {
    if (damagePhotoFile) {
      visionAnalysis = {
        isRelevantProduct: false,
        damageVisible: false,
        confidenceScore: 0.0,
        assessmentNotes: `Photo evidence attached ("${damagePhotoFile.name}") for stated reason: "${userReason}". Automated vision verification was unavailable — routed to Atelier Concierge manual review.`,
      };
    } else {
      visionAnalysis = {
        isRelevantProduct: false,
        damageVisible: false,
        confidenceScore: 0.0,
        assessmentNotes:
          'No defect photo attached; routed to standard Atelier Concierge manual review queue.',
      };
    }
  }

  const confidence = Math.min(1, Math.max(0, Number(visionAnalysis.confidenceScore ?? 0)));
  const autoApproved =
    Boolean(visionAnalysis.isRelevantProduct) &&
    Boolean(visionAnalysis.damageVisible) &&
    confidence >= 0.85;

  // Must strictly match SQL CHECK constraint: ('auto_approved', 'pending_review', 'rejected')
  const triageStatus = autoApproved ? 'auto_approved' : 'pending_review';

  const recordPayload = {
    order_id: orderId,
    clerk_user_id: clerkUserId || 'guest',
    reason: userReason,
    evidence_image_url: evidenceImageUrl || null,
    ai_damage_verified: Boolean(visionAnalysis.damageVisible),
    ai_confidence_score: Number(confidence.toFixed(2)),
    ai_assessment_notes: visionAnalysis.assessmentNotes || '',
    status: triageStatus,
    created_at: new Date().toISOString(),
  };

  let savedRow = { id: `local-${Date.now()}`, ...recordPayload };

  if (client) {
    try {
      const { data, error } = await client
        .from('refund_requests')
        .insert({
          order_id: recordPayload.order_id,
          clerk_user_id: recordPayload.clerk_user_id,
          reason: recordPayload.reason,
          evidence_image_url: recordPayload.evidence_image_url,
          ai_damage_verified: recordPayload.ai_damage_verified,
          ai_confidence_score: recordPayload.ai_confidence_score,
          ai_assessment_notes: recordPayload.ai_assessment_notes,
          status: recordPayload.status,
        })
        .select()
        .single();

      if (!error && data) {
        savedRow = data;
      } else if (error) {
        console.warn('[Refund Triage] Supabase insert error:', error.message);
      }
    } catch (err) {
      console.warn('[Refund Triage] Supabase insert skipped:', err?.message);
    }
  }

  try {
    localStorage.setItem(getLocalRefundKey(orderId), JSON.stringify([savedRow]));
  } catch {
    // Ignore storage error
  }

  return savedRow;
}

export async function fetchOrderRefundRequests(
  orderId,
  client = defaultSupabase
) {
  if (!orderId) return [];

  if (client) {
    try {
      const { data, error } = await client
        .from('refund_requests')
        .select('*')
        .eq('order_id', orderId)
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data) && data.length > 0) {
        return data;
      }
    } catch {
      // Fallback to localStorage below
    }
  }

  try {
    const raw = localStorage.getItem(getLocalRefundKey(orderId));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Ignore error
  }

  return [];
}

