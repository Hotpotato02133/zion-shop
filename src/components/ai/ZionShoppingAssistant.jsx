import { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useUser } from '@clerk/clerk-react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Sparkles,
  ArrowUp,
  ShoppingBag,
  X,
  Check,
  ArrowUpRight,
  RotateCcw,
  Heart,
  ImagePlus,
  RefreshCw,
  Star,
  Package,
  Truck,
  Scissors,
} from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useCurrency } from '../../context/CurrencyContext';
import { useSupabase } from '../../context/SupabaseContext';
import { getCustomerPreferences } from '../../lib/settings';
import { STATUS_META, isCodOrder, isCodOrderApproved, money } from '../../lib/orders';
import BrandLogo from '../BrandLogo';
import {
  isAiConfigured,
  generateTextEmbedding,
  callGeminiFlash,
  checkAndLogRateLimit,
  getLiveOrFallbackCatalog,
  rankCatalogLocally,
  normalizeCatalogProduct,
  fileToGenerativePart,
} from '../../services/aiService';

const CURATED_STARTERS = [
  {
    eyebrow: 'Weekend · Under $150',
    title: 'Minimalist weekend edit',
    prompt: 'Minimalist weekend outfit under $150',
  },
  {
    eyebrow: 'Weather · Layering',
    title: 'Rainy day architecture',
    prompt: 'Rainy day architectural layering',
  },
  {
    eyebrow: 'Transit · Capsule',
    title: 'Monochrome travel kit',
    prompt: 'Monochrome travel essentials',
  },
  {
    eyebrow: 'Evening · Statement',
    title: 'Tailored look with leather',
    prompt: 'Tailored evening look with leather accents',
  },
];

const QUICK_FILTERS = [
  { label: 'Under $100', prompt: 'Show me minimalist wardrobe pieces under $100' },
  { label: 'Outerwear', prompt: 'Recommend structured outerwear jackets for layering' },
  { label: 'Footwear', prompt: 'Suggest versatile monochrome footwear and leather boots' },
  { label: 'Bestsellers', prompt: 'Curate a look using ZION bestsellers' },
];

const FOLLOW_UP_SUGGESTIONS = [
  'Show more affordable options',
  'Add matching footwear',
  'Pair with an everyday bag',
  'Make it more formal',
];

function formatTime(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(date);
  } catch {
    return '';
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => resolve('');
    reader.readAsDataURL(file);
  });
}

function buildLocalStylistReply(userQuery, matchedProducts) {
  if (!matchedProducts || matchedProducts.length === 0) {
    return "I couldn't find an exact match in our current capsule, but explore our Tops, Outerwear, and Accessories for foundational monochrome silhouettes.";
  }
  const top = matchedProducts.slice(0, 3);
  const names = top
    .map((p) => `${p.name} ($${Number(p.price || 0).toFixed(0)})`)
    .join(', ');
  const total = top.reduce((sum, p) => sum + Number(p.price || 0), 0);

  return `For "${userQuery}", I've selected ${top.length} cohesive ${
    top.length === 1 ? 'piece' : 'pieces'
  } from the ZION archive: ${names}. Together this edit totals $${total.toFixed(
    0
  )} — add individual pieces or the complete look directly to your bag below.`;
}

const ORDER_INTENT_REGEX =
  /\b(order|orders|track|tracking|shipping|shipment|delivery|deliver|courier|cod|status|return|refund|package|parcel|zion-[a-z0-9-]+)\b/i;

const REFINEMENT_INTENT_REGEX =
  /^(add|pair|swap|make|show|cheaper|more|less|under|below|what about|how about|instead|and|also|with)\b/i;

function getChatHistoryKey(userId) {
  return `zion_stylist_history_${userId || 'guest'}`;
}

function loadSavedHistory(userId) {
  try {
    const raw = localStorage.getItem(getChatHistoryKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-16) : [];
  } catch {
    return [];
  }
}

function saveHistory(userId, msgs) {
  try {
    const compact = msgs.slice(-16).map((m) => ({
      ...m,
      imagePreview: null,
    }));
    localStorage.setItem(getChatHistoryKey(userId), JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors
  }
}

function buildLocalOrderReply(orders, userQuery) {
  if (!orders || orders.length === 0) {
    return "I checked your account and couldn't find any orders placed yet. Once you complete a checkout, I can track shipping, COD approval, and delivery status right here.";
  }
  const latest = orders[0];
  const statusLabel = STATUS_META[latest.status]?.label || latest.status;
  const codNote =
    isCodOrder(latest) && latest.status === 'to_ship'
      ? isCodOrderApproved(latest)
        ? ' Your Cash on Delivery order is approved and being prepared for courier dispatch.'
        : ' Your Cash on Delivery order is currently awaiting store approval.'
      : '';
  const trackingNote = latest.tracking_number
    ? ` Shipped via ${latest.courier || 'Express Courier'} (Tracking: ${latest.tracking_number}).`
    : '';
  return `Your latest order ${latest.order_number} (${money(latest.total)}) is currently "${statusLabel}".${codNote}${trackingNote}${
    orders.length > 1 && /all|orders/i.test(userQuery)
      ? ` I've also pulled up your ${orders.length} most recent orders below.`
      : ''
  }`;
}

function buildSmartFollowUps(products = [], hasOrders = false) {
  if (hasOrders && products.length === 0) {
    return ['Style a look for my next order', 'Show bestsellers under $100', 'Recommend outerwear'];
  }
  const categories = new Set(products.map((p) => String(p.category || '').toLowerCase()));
  const suggestions = [];

  if (!categories.has('footwear')) {
    suggestions.push('Add matching footwear');
  }
  if (!categories.has('outerwear')) {
    suggestions.push('Layer with outerwear');
  }
  if (!categories.has('accessories')) {
    suggestions.push('Pair with an everyday bag');
  }
  suggestions.push('Show options under $100');

  return suggestions.slice(0, 3);
}

export function ZionShoppingAssistant() {
  const { user, isSignedIn } = useUser();
  const {
    cart,
    cartCount,
    wishlist,
    addToCart,
    addToWishlist,
    removeFromWishlist,
  } = useApp();
  const { supabase, isConfigured } = useSupabase();
  const { formatPrice } = useCurrency();
  const navigate = useNavigate();
  const location = useLocation();
  const prefersReducedMotion = useReducedMotion();

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState(() => loadSavedHistory(user?.id));
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState('Curating from the ZION archive...');
  const [addedIds, setAddedIds] = useState({});
  const [attachedImage, setAttachedImage] = useState(null); // { file, previewUrl, name }

  const [customerPrefs, setCustomerPrefs] = useState(() => getCustomerPreferences(user?.id));

  useEffect(() => {
    setCustomerPrefs(getCustomerPreferences(user?.id));
  }, [user?.id, isOpen]);

  useEffect(() => {
    setMessages(loadSavedHistory(user?.id));
  }, [user?.id]);

  useEffect(() => {
    saveHistory(user?.id, messages);
  }, [user?.id, messages]);

  const scrollRef = useRef(null);
  const textareaRef = useRef(null);
  const triggerRef = useRef(null);
  const fileInputRef = useRef(null);
  const wasOpenRef = useRef(false);

  const hasConversation = messages.length > 0;

  // Scroll to bottom when messages or loading change
  useEffect(() => {
    if (scrollRef.current && isOpen) {
      scrollRef.current.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
      });
    }
  }, [messages, loading, isOpen, prefersReducedMotion]);

  // Manage focus on open/close and Escape key dismissal
  useEffect(() => {
    if (isOpen) {
      wasOpenRef.current = true;
      const timer = setTimeout(() => {
        textareaRef.current?.focus({ preventScroll: true });
      }, 120);

      const handleKeyDown = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          setIsOpen(false);
        }
      };

      document.addEventListener('keydown', handleKeyDown);
      return () => {
        clearTimeout(timer);
        document.removeEventListener('keydown', handleKeyDown);
      };
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen]);

  // Auto-resize composer textarea up to 4 rows without showing a scrollbar prematurely
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const MAX_HEIGHT = 108;
    el.style.height = '0px';
    const contentHeight = el.scrollHeight;
    el.style.height = `${Math.max(Math.min(contentHeight, MAX_HEIGHT), 36)}px`;
    el.style.overflowY = contentHeight > MAX_HEIGHT ? 'auto' : 'hidden';
  }, [input, isOpen]);

  const markAdded = useCallback((key) => {
    setAddedIds((prev) => ({ ...prev, [key]: true }));
    setTimeout(() => {
      setAddedIds((prev) => ({ ...prev, [key]: false }));
    }, 2000);
  }, []);

  const getCartQuantity = useCallback(
    (productId) => {
      const match = cart.find(
        (item) => String(item.productId ?? item.id) === String(productId)
      );
      return match?.quantity || 0;
    },
    [cart]
  );

  const isProductWishlisted = useCallback(
    (productId) =>
      wishlist.some(
        (item) => String(item.productId ?? item.id) === String(productId)
      ),
    [wishlist]
  );

  const handleToggleWishlist = (product) => {
    const normalized = normalizeCatalogProduct(product);
    if (isProductWishlisted(normalized.id)) {
      removeFromWishlist(normalized.id);
    } else {
      addToWishlist({
        id: normalized.id,
        productId: normalized.id,
        name: normalized.name,
        price: normalized.price,
        originalPrice: normalized.originalPrice,
        image: normalized.image,
        category: normalized.category,
        stock: normalized.stock,
      });
    }
  };

  const handleAddSingle = (product, key) => {
    const normalized = normalizeCatalogProduct(product);
    addToCart(
      {
        id: normalized.id,
        productId: normalized.id,
        name: normalized.name,
        price: normalized.price,
        originalPrice: normalized.originalPrice,
        image: normalized.image,
        category: normalized.category,
        stock: normalized.stock,
      },
      1
    );
    markAdded(key);
  };

  const handleAddAllToCart = (products, bundleKey) => {
    products.forEach((product) => {
      const normalized = normalizeCatalogProduct(product);
      addToCart(
        {
          id: normalized.id,
          productId: normalized.id,
          name: normalized.name,
          price: normalized.price,
          originalPrice: normalized.originalPrice,
          image: normalized.image,
          category: normalized.category,
          stock: normalized.stock,
        },
        1
      );
    });
    markAdded(bundleKey);
  };

  const handleImageSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const previewUrl = await readFileAsDataUrl(file);
    setAttachedImage({ file, previewUrl, name: file.name });
    if (fileInputRef.current) fileInputRef.current.value = '';
    textareaRef.current?.focus();
  };

  const handleSendMessage = async (promptText, retryImage = null) => {
    const imageToSend = retryImage ?? attachedImage;
    const rawText = (promptText ?? input).trim();
    const userMessage =
      rawText || (imageToSend ? 'Find ZION pieces inspired by this look' : '');

    if ((!userMessage && !imageToSend) || loading) return;

    setInput('');
    if (!retryImage) setAttachedImage(null);

    const priorMessages = messages.slice(-6);
    const timestamp = formatTime();
    setMessages((prev) => [
      ...prev,
      {
        id: `u-${Date.now()}`,
        role: 'user',
        text: userMessage,
        imagePreview: imageToSend?.previewUrl || null,
        timestamp,
      },
    ]);
    setLoading(true);
    const isOrderQuery = !imageToSend && ORDER_INTENT_REGEX.test(userMessage);
    setLoadingStage(
      imageToSend
        ? 'Analyzing silhouette & textures...'
        : isOrderQuery
        ? 'Checking your live atelier orders...'
        : 'Scanning the ZION archive...'
    );

    try {
      await checkAndLogRateLimit(user?.id, 'shopping_assistant', 25, supabase);

      // Build customer context (sizing profile, cart, wishlist, route)
      const shopperContext = {
        sizingProfile: {
          topSize: customerPrefs.top_size,
          bottomSize: customerPrefs.bottom_size,
          footwearSize: customerPrefs.footwear_size,
          silhouette: customerPrefs.silhouette,
          palette: customerPrefs.palette_preference,
        },
        currentBag: cart.map((i) => ({
          name: i.name,
          category: i.category,
          price: i.price,
          quantity: i.quantity || 1,
        })),
        savedWishlist: wishlist.slice(0, 6).map((i) => ({
          name: i.name,
          category: i.category,
          price: i.price,
        })),
        currentPage: location.pathname,
      };

      // Live Order-Status Lookup path
      if (isOrderQuery) {
        if (!isSignedIn || !user?.id) {
          setMessages((prev) => [
            ...prev,
            {
              id: `a-${Date.now()}`,
              role: 'assistant',
              text: 'Please sign in to your ZION Atelier account so I can securely look up your live order status, COD approval, and courier tracking details.',
              recommendedProducts: [],
              requireSignInForOrders: true,
              followUps: ['Minimalist weekend outfit under $150', 'Show bestsellers'],
              timestamp: formatTime(),
            },
          ]);
          return;
        }

        let userOrders = [];
        if (isConfigured && supabase && user?.id) {
          const { data: orderRows } = await supabase
            .from('orders')
            .select(
              'id, order_number, status, payment_status, payment_method, total, courier, tracking_number, return_status, shipping_address, created_at, order_items(name, quantity, price), order_events(status, note, created_at)'
            )
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
            .limit(5);
          if (Array.isArray(orderRows)) {
            userOrders = orderRows;
          }
        }

        let orderReply = '';
        if (isAiConfigured && userOrders.length > 0) {
          try {
            const orderSummaryJson = JSON.stringify(
              userOrders.map((o) => ({
                order_number: o.order_number,
                status: STATUS_META[o.status]?.label || o.status,
                payment_method: o.payment_method,
                payment_status: o.payment_status,
                cod_approved: isCodOrder(o) ? isCodOrderApproved(o) : null,
                total_usd: o.total,
                courier: o.courier,
                tracking_number: o.tracking_number,
                return_status: o.return_status,
                items: (o.order_items || []).map((i) => `${i.name} x${i.quantity}`),
                placed_at: o.created_at,
              }))
            );

            const aiOrderRes = await callGeminiFlash({
              systemInstruction:
                'You are ZION Atelier Privé Concierge. Answer the customer order inquiry concisely (2-3 sentences), accurately using ONLY the verified order JSON provided. Never invent tracking numbers or dates.',
              prompt: `Customer Question: "${userMessage}"\nVerified Customer Orders: ${orderSummaryJson}\nReturn JSON: { "replyText": "concise warm answer" }`,
              responseMimeType: 'application/json',
              feature: 'shopping_assistant_orders',
              client: supabase,
            });
            if (aiOrderRes?.replyText) orderReply = aiOrderRes.replyText;
          } catch (orderAiErr) {
            console.warn('Gemini order status fallback:', orderAiErr?.message);
          }
        }

        if (!orderReply) {
          orderReply = buildLocalOrderReply(userOrders, userMessage);
        }

        const orderCodeMatch = userMessage.match(/zion-[a-z0-9-]+/i);
        const displayOrders = orderCodeMatch
          ? userOrders.filter((o) =>
              String(o.order_number || '').toLowerCase().includes(orderCodeMatch[0].toLowerCase())
            )
          : userOrders.slice(0, 3);

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: orderReply,
            recommendedProducts: [],
            orderCards: displayOrders.length > 0 ? displayOrders : userOrders.slice(0, 2),
            followUps: buildSmartFollowUps([], true),
            timestamp: formatTime(),
          },
        ]);
        return;
      }

      // Optional Step 0: Analyze attached inspiration photo if provided
      let effectiveQuery = userMessage;
      let imagePart = null;

      if (imageToSend?.file) {
        if (isAiConfigured) {
          try {
            imagePart = await fileToGenerativePart(imageToSend.file);
            const visionPrompt = `Analyze this fashion inspiration photo for a monochrome luxury minimalist store (Tops, Bottoms, Outerwear, Footwear, Accessories).
Return JSON with:
- "searchQuery": concise 1-sentence description of garments, silhouette, material, and vibe.`;
            const visionRes = await callGeminiFlash({
              prompt: visionPrompt,
              imageParts: [imagePart],
              responseMimeType: 'application/json',
              feature: 'shopping_assistant_vision',
              client: supabase,
            });
            if (visionRes?.searchQuery) {
              effectiveQuery = `${userMessage}. Visual reference: ${visionRes.searchQuery}`;
            }
          } catch (visionErr) {
            console.warn('Vision attachment fallback:', visionErr?.message);
          }
        } else {
          const cleanName = imageToSend.name
            .replace(/\.[^/.]+$/, '')
            .replace(/[-_]+/g, ' ')
            .trim();
          if (cleanName.length > 2) {
            effectiveQuery = `${userMessage} ${cleanName}`;
          }
        }
      }

      // Enrich retrieval query with conversation context when user sends a follow-up refinement
      let retrievalQuery = effectiveQuery;
      const lastUserMsg = [...priorMessages].reverse().find((m) => m.role === 'user');
      const lastAssistantMsg = [...priorMessages].reverse().find((m) => m.role === 'assistant');
      if (
        !imageToSend &&
        priorMessages.length > 0 &&
        (userMessage.split(/\s+/).length <= 7 || REFINEMENT_INTENT_REGEX.test(userMessage))
      ) {
        const prevContext = [
          lastUserMsg?.text || '',
          lastAssistantMsg?.recommendedProducts?.map((p) => p.name).join(', ') || '',
        ]
          .filter(Boolean)
          .join(' | ');
        if (prevContext) {
          retrievalQuery = `${effectiveQuery} (following up on: ${prevContext})`;
        }
      }

      // If user asks to style their bag or wishlist, include those items in retrieval
      if (/\b(bag|cart|wishlist|saved)\b/i.test(userMessage)) {
        const refItems = [
          ...cart.map((i) => `${i.name} (${i.category || ''})`),
          ...wishlist.slice(0, 4).map((i) => `${i.name} (${i.category || ''})`),
        ].join(', ');
        if (refItems) {
          retrievalQuery = `${retrievalQuery}. Complementary to: ${refItems}`;
        }
      }

      setLoadingStage('Matching in-stock silhouettes...');

      // Step 1: Retrieve candidate products (pgvector RPC first, then live/fallback catalog)
      let candidates = [];

      if (isAiConfigured && supabase) {
        try {
          const queryVector = await generateTextEmbedding(retrievalQuery, {
            client: supabase,
            feature: 'shopping_assistant_embed',
          });
          const { data: matched, error: rpcErr } = await supabase.rpc('match_products', {
            query_embedding: queryVector,
            match_threshold: 0.28,
            match_count: 10,
          });
          if (!rpcErr && Array.isArray(matched) && matched.length > 0) {
            candidates = matched.map(normalizeCatalogProduct).filter((p) => p.stock > 0);
          }
        } catch {
          // Fallback to catalog ranking below
        }
      }

      if (candidates.length === 0) {
        const fullCatalog = await getLiveOrFallbackCatalog(supabase);
        const ranked = rankCatalogLocally(fullCatalog, retrievalQuery, 10);
        candidates = (ranked.length > 0 ? ranked : fullCatalog.slice(0, 8)).filter(
          (p) => p.stock > 0
        );
      }

      setLoadingStage('Composing your editorial edit...');

      // Step 2: Multi-turn Gemini Flash reasoning with full conversation history & shopper context
      let replyText = '';
      let finalProducts = candidates.slice(0, 3);

      if (isAiConfigured && candidates.length > 0) {
        try {
          const catalogContext = JSON.stringify(
            candidates.map((p) => ({
              id: p.id,
              name: p.name,
              price: p.price,
              category: p.category,
              description: p.description,
              specs: p.specs,
            }))
          );

          const historyContents = priorMessages.map((m) => {
            if (m.role === 'user') {
              return { role: 'user', parts: [{ text: m.text }] };
            }
            const recSummary =
              m.recommendedProducts?.length > 0
                ? ` [Previously recommended: ${m.recommendedProducts
                    .map((p) => `${p.name} ($${p.price}, id:${p.id})`)
                    .join(', ')}]`
                : '';
            return { role: 'model', parts: [{ text: `${m.text}${recSummary}` }] };
          });

          const currentTurnParts = [
            {
              text: `Shopper Profile & Live Session Context:
${JSON.stringify(shopperContext)}

Available In-Stock Candidate Catalog for This Turn:
${catalogContext}

Latest Customer Message: "${effectiveQuery}"

Instructions:
1. Remember our prior conversation turns above (e.g., if the user says "more formal", "cheaper", or "add footwear", evolve the previous look).
2. Tailor fit/sizing notes using their saved sizingProfile (${customerPrefs.top_size} tops, ${customerPrefs.bottom_size} bottoms, ${customerPrefs.footwear_size} footwear, ${customerPrefs.silhouette} silhouette) when relevant.
3. Recommend 1 to 4 specific products ONLY from the Available In-Stock Candidate Catalog above (or 0 if pure styling/sizing advice).
4. Respect all budget, occasion, or styling constraints (prices are in USD $).
5. Keep your response concise (2 to 3 sentences), warm, and editorial.
6. Return STRICT JSON:
{
  "replyText": "your stylist recommendation",
  "selectedProductIds": ["exact-id-1", "exact-id-2"]
}`,
            },
          ];
          if (imagePart) {
            currentTurnParts.push(imagePart);
          }

          const aiResponse = await callGeminiFlash({
            contents: [...historyContents, { role: 'user', parts: currentTurnParts }],
            systemInstruction:
              'You are "Zion Stylist", a refined minimalist luxury fashion advisor for ZION Atelier Privé. Maintain multi-turn context, use the shopper sizing/bag context naturally, and NEVER invent products outside the provided JSON catalog.',
            responseMimeType: 'application/json',
            feature: 'shopping_assistant',
            client: supabase,
          });

          const selectedIds = Array.isArray(aiResponse?.selectedProductIds)
            ? aiResponse.selectedProductIds.map((id) => String(id))
            : [];
          const picked = candidates.filter((p) => selectedIds.includes(String(p.id)));
          if (picked.length > 0) {
            finalProducts = picked.slice(0, 4);
          } else if (Array.isArray(aiResponse?.selectedProductIds) && selectedIds.length === 0) {
            finalProducts = [];
          }
          if (aiResponse?.replyText) {
            replyText = aiResponse.replyText;
          }
        } catch (aiErr) {
          console.warn('Gemini assistant fallback:', aiErr?.message);
        }
      }

      if (!replyText) {
        replyText = buildLocalStylistReply(userMessage, finalProducts);
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: replyText,
          recommendedProducts: finalProducts,
          followUps: buildSmartFollowUps(finalProducts),
          timestamp: formatTime(),
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          text:
            err?.message ||
            'Our atelier stylist is momentarily unavailable. Please try again shortly.',
          recommendedProducts: [],
          isError: true,
          retryPrompt: userMessage,
          timestamp: formatTime(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleResetChat = () => {
    setMessages([]);
    try {
      localStorage.removeItem(getChatHistoryKey(user?.id));
    } catch {
      // ignore
    }
    setInput('');
    setAttachedImage(null);
    textareaRef.current?.focus();
  };

  const handleComposerKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  return (
    <>
      {/* Hidden file input for visual look inspiration */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleImageSelect}
        aria-label="Attach outfit inspiration image"
      />

      {/* Floating Atelier AI Launcher Pill (hidden smoothly while drawer is open) */}
      <AnimatePresence>
        {!isOpen && (
          <motion.button
            ref={triggerRef}
            type="button"
            onClick={() => setIsOpen(true)}
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 16, scale: 0.96 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
            whileHover={prefersReducedMotion ? undefined : { y: -2 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
            transition={{ duration: 0.2 }}
            aria-label="Open Zion AI Stylist"
            aria-expanded={isOpen}
            aria-controls="zion-ai-stylist-drawer"
            className="fixed bottom-6 right-6 sm:bottom-8 sm:right-8 z-40 flex items-center gap-2.5 bg-neutral-950 text-white pl-4 pr-5 py-3 rounded-full shadow-[0_14px_34px_rgba(0,0,0,0.28)] border border-white/15 hover:bg-black hover:border-white/30 transition-colors cursor-pointer group"
          >
            <span className="relative flex items-center justify-center w-6 h-6 rounded-full bg-white/10">
              <Sparkles className="w-3.5 h-3.5 text-white transition-transform duration-300 group-hover:rotate-12" />
              <span
                className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-white ring-2 ring-neutral-950"
                aria-hidden="true"
              />
            </span>
            <span className="text-[13px] font-medium tracking-tight">
              Ask Zion Stylist
            </span>
          </motion.button>
        )}
      </AnimatePresence>

      {/* Slide-Over Modern Luxury Atelier Drawer */}
      <AnimatePresence>
        {isOpen && (
          <div className="fixed inset-0 z-[60] flex justify-end sm:p-3">
            {/* Dimmed Backdrop with Scroll Lock */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.05 : 0.22 }}
              className="fixed inset-0 bg-black/45 backdrop-blur-sm zion-backdrop-lock"
              onClick={() => setIsOpen(false)}
              aria-hidden="true"
            />

            {/* Floating Sheet on Desktop / Edge-to-Edge on Mobile */}
            <motion.aside
              id="zion-ai-stylist-drawer"
              data-ui
              initial={prefersReducedMotion ? { opacity: 0 } : { x: '104%', opacity: 0.85 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { x: 0, opacity: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { x: '104%', opacity: 0.85 }}
              transition={{
                type: 'tween',
                duration: prefersReducedMotion ? 0.08 : 0.3,
                ease: [0.16, 1, 0.3, 1],
              }}
              className="relative z-10 w-full sm:w-[460px] max-w-full h-[100dvh] sm:h-full bg-white text-neutral-950 flex flex-col sm:rounded-2xl shadow-[0_24px_70px_rgba(0,0,0,0.28)] border border-neutral-200/90 overflow-hidden"
              role="dialog"
              aria-modal="true"
              aria-labelledby="zion-stylist-title"
            >
              {/* Refined Editorial Header */}
              <header className="px-5 py-4 border-b border-neutral-200/80 bg-white flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-neutral-950 text-white flex items-center justify-center shrink-0">
                    <Sparkles className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2
                        id="zion-stylist-title"
                        className="font-heading text-[15px] font-semibold tracking-tight text-neutral-950 truncate"
                      >
                        Zion Stylist
                      </h2>
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-neutral-100 text-neutral-700 shrink-0">
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isAiConfigured ? 'bg-neutral-950' : 'bg-neutral-500'
                          }`}
                          aria-hidden="true"
                        />
                        {isAiConfigured ? 'Live' : 'Atelier Mode'}
                      </span>
                    </div>
                    <p className="text-xs text-neutral-500 truncate mt-0.5">
                      Personal curation &amp; instant bag builder
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {/* Live Bag Pill Shortcut */}
                  {cartCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsOpen(false);
                        navigate('/cart');
                      }}
                      className="inline-flex items-center gap-1.5 h-9 px-2.5 rounded-xl bg-neutral-100 hover:bg-neutral-950 text-neutral-900 hover:text-white text-xs font-medium transition-colors mr-0.5 tabular-nums cursor-pointer"
                      aria-label={`Open shopping bag with ${cartCount} items`}
                    >
                      <ShoppingBag className="w-3.5 h-3.5" />
                      <span>{cartCount}</span>
                    </button>
                  )}

                  {hasConversation && (
                    <button
                      type="button"
                      onClick={handleResetChat}
                      title="Start new session"
                      aria-label="Start new styling session"
                      className="w-9 h-9 rounded-xl flex items-center justify-center text-neutral-500 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    title="Close stylist (Esc)"
                    aria-label="Close Zion Stylist"
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-neutral-500 hover:text-neutral-950 hover:bg-neutral-100 transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </header>

              {/* Scrollable Main Canvas */}
              <div
                ref={scrollRef}
                className="flex-1 overflow-y-auto zion-chat-scroll px-5 py-5 bg-white"
                aria-live="polite"
                aria-relevant="additions"
              >
                {!hasConversation ? (
                  /* Structured Welcome / Empty State — No Dead Void, No Broken Horizontal Scrollbar */
                  <div className="space-y-6">
                      {/* Editorial Greeting */}
                      <div className="pt-1">
                        <BrandLogo variant="black" className="h-7 mb-2.5" />
                        <h3 className="font-heading text-[22px] leading-snug font-semibold tracking-tight text-neutral-950">
                          What are we styling today?
                        </h3>
                        <p className="text-sm text-neutral-600 leading-relaxed mt-2">
                          Share an occasion, silhouette, weather, or budget — check live order tracking, or attach a reference photo for a tailored monochrome edit.
                        </p>

                        {/* Active Sizing & Bag Context Strip */}
                        <div className="mt-3 flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-neutral-100 text-[11px] font-medium text-neutral-700">
                            <Scissors className="w-3 h-3 text-neutral-500" />
                            Fit memory: {customerPrefs.top_size} · {customerPrefs.bottom_size}W
                          </span>
                          {cartCount > 0 && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-neutral-100 text-[11px] font-medium text-neutral-700">
                              <ShoppingBag className="w-3 h-3 text-neutral-500" />
                              {cartCount} in bag
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Curated 2×2 Starter Cards Grid */}
                      <div>
                        <p className="text-xs font-medium text-neutral-500 mb-2.5">
                          Curated starting points
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {CURATED_STARTERS.map((starter) => (
                            <button
                              key={starter.prompt}
                              type="button"
                              disabled={loading}
                              onClick={() => handleSendMessage(starter.prompt)}
                              className="group text-left p-3.5 rounded-xl bg-neutral-50 hover:bg-neutral-950 border border-neutral-200/80 hover:border-neutral-950 transition-colors duration-200 flex flex-col justify-between gap-2.5 disabled:opacity-50 cursor-pointer"
                            >
                              <div className="flex items-center justify-between gap-2 w-full">
                                <span className="text-[11px] font-medium text-neutral-500 group-hover:text-neutral-300 transition-colors">
                                  {starter.eyebrow}
                                </span>
                                <ArrowUpRight className="w-3.5 h-3.5 text-neutral-400 group-hover:text-white transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 shrink-0" />
                              </div>
                              <span className="text-[13px] font-medium text-neutral-900 group-hover:text-white leading-snug transition-colors">
                                {starter.title}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Wrapped Quick Filters (Zero Horizontal Overflow) */}
                      <div>
                        <p className="text-xs font-medium text-neutral-500 mb-2.5">
                          Browse by focus
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {isSignedIn && (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => handleSendMessage('Check the status of my latest order')}
                              className="px-3.5 py-1.5 rounded-full bg-neutral-950 hover:bg-black text-white border border-neutral-950 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
                            >
                              <Package className="w-3 h-3" />
                              Track my order
                            </button>
                          )}
                          {cartCount > 0 && (
                            <button
                              type="button"
                              disabled={loading}
                              onClick={() => handleSendMessage('Style pieces that pair with what is currently in my bag')}
                              className="px-3.5 py-1.5 rounded-full bg-neutral-100 hover:bg-neutral-950 text-neutral-900 hover:text-white border border-neutral-200 hover:border-neutral-950 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              Style my bag ({cartCount})
                            </button>
                          )}
                          {QUICK_FILTERS.map((filter) => (
                            <button
                              key={filter.label}
                              type="button"
                              disabled={loading}
                              onClick={() => handleSendMessage(filter.prompt)}
                              className="px-3.5 py-1.5 rounded-full bg-white hover:bg-neutral-950 text-neutral-700 hover:text-white border border-neutral-200 hover:border-neutral-950 text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              {filter.label}
                            </button>
                          ))}
                        </div>
                      </div>
                  </div>
                ) : (
                  /* Active Conversation Feed */
                  <div className="space-y-6">
                    {messages.map((msg, idx) => {
                      const isLatest = idx === messages.length - 1;
                      const bundleTotal = (msg.recommendedProducts || []).reduce(
                        (sum, item) => sum + Number(item.price || 0),
                        0
                      );
                      const bundleKey = `bundle-${msg.id}`;
                      const isBundleAdded = Boolean(addedIds[bundleKey]);

                      return (
                        <motion.div
                          key={msg.id}
                          initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, y: 10 }}
                          animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
                          transition={{ duration: 0.22, ease: 'easeOut' }}
                          className={`flex flex-col ${
                            msg.role === 'user' ? 'items-end' : 'items-start'
                          }`}
                        >
                          {/* Sender Metadata Row */}
                          <div
                            className={`flex items-center gap-2 mb-1.5 ${
                              msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'
                            }`}
                          >
                            {msg.role === 'assistant' && (
                              <span
                                className="w-5 h-5 rounded-md bg-neutral-950 text-white flex items-center justify-center shrink-0"
                                aria-hidden="true"
                              >
                                <Sparkles className="w-3 h-3" />
                              </span>
                            )}
                            <span className="text-xs font-medium text-neutral-500">
                              {msg.role === 'user' ? 'You' : 'Zion Stylist'}
                            </span>
                            {msg.timestamp && (
                              <span className="text-[11px] text-neutral-400 tabular-nums">
                                {msg.timestamp}
                              </span>
                            )}
                          </div>

                          {/* Optional Attached Inspiration Image Preview */}
                          {msg.imagePreview && (
                            <div className="mb-2 overflow-hidden rounded-xl border border-neutral-200 max-w-[180px]">
                              <img
                                src={msg.imagePreview}
                                alt="Uploaded styling reference"
                                className="w-full h-28 object-cover block"
                              />
                            </div>
                          )}

                          {/* Message Bubble */}
                          <div
                            className={`max-w-[88%] px-4 py-3 text-sm leading-relaxed ${
                              msg.role === 'user'
                                ? 'bg-neutral-950 text-white rounded-2xl rounded-br-sm'
                                : msg.isError
                                ? 'bg-neutral-50 text-neutral-800 border border-neutral-300 rounded-2xl rounded-tl-sm'
                                : 'bg-neutral-50 text-neutral-900 border border-neutral-200/80 rounded-2xl rounded-tl-sm'
                            }`}
                          >
                            {msg.text}

                            {msg.isError && msg.retryPrompt && (
                              <button
                                type="button"
                                onClick={() => handleSendMessage(msg.retryPrompt)}
                                className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-neutral-950 underline underline-offset-4 hover:text-neutral-600 cursor-pointer"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Try again</span>
                              </button>
                            )}

                            {msg.requireSignInForOrders && (
                              <button
                                type="button"
                                onClick={() => {
                                  setIsOpen(false);
                                  navigate('/login');
                                }}
                                className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-neutral-950 text-white text-xs font-medium hover:bg-black transition-colors cursor-pointer"
                              >
                                <Package className="w-3.5 h-3.5" />
                                <span>Sign in to track orders</span>
                              </button>
                            )}
                          </div>

                          {/* Live Order Status Cards inside Chat */}
                          {msg.orderCards?.length > 0 && (
                            <div className="mt-3 w-full space-y-2">
                              {msg.orderCards.map((ord) => {
                                const statusLabel = STATUS_META[ord.status]?.label || ord.status;
                                return (
                                  <div
                                    key={ord.id}
                                    className="rounded-2xl border border-neutral-200 bg-neutral-50/80 p-3.5 space-y-2"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-mono text-xs font-semibold text-neutral-950">
                                        {ord.order_number}
                                      </span>
                                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-neutral-950 text-white">
                                        {statusLabel}
                                      </span>
                                    </div>
                                    <div className="text-xs text-neutral-600 flex flex-wrap items-center justify-between gap-1">
                                      <span>
                                        {(ord.order_items || []).reduce(
                                          (sum, it) => sum + (it.quantity || 1),
                                          0
                                        )}{' '}
                                        item(s) · {formatPrice(ord.total)}
                                      </span>
                                      <span className="text-neutral-500">
                                        {isCodOrder(ord) ? 'COD' : 'PayMongo'}
                                      </span>
                                    </div>
                                    {(ord.courier || ord.tracking_number) && (
                                      <div className="flex items-center gap-1.5 text-[11px] text-neutral-700 bg-white px-2.5 py-1.5 rounded-lg border border-neutral-200/80">
                                        <Truck className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">
                                          {ord.courier || 'Courier'}
                                          {ord.tracking_number ? ` · ${ord.tracking_number}` : ''}
                                        </span>
                                      </div>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setIsOpen(false);
                                        navigate(`/orders/${ord.id}`);
                                      }}
                                      className="w-full py-2 px-3 rounded-xl bg-white hover:bg-neutral-950 text-neutral-950 hover:text-white border border-neutral-200 hover:border-neutral-950 text-xs font-medium transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                      <span>Open live order timeline</span>
                                      <ArrowUpRight className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Curated Product Edit Block */}
                          {msg.recommendedProducts?.length > 0 && (
                            <div className="mt-3 w-full rounded-2xl border border-neutral-200/90 bg-neutral-50/70 p-3 space-y-2.5">
                              {/* Edit Header with Piece Count & Total */}
                              <div className="flex items-center justify-between px-1">
                                <span className="text-xs font-medium text-neutral-600">
                                  Curated edit · {msg.recommendedProducts.length}{' '}
                                  {msg.recommendedProducts.length === 1 ? 'piece' : 'pieces'}
                                </span>
                                <span className="text-xs font-semibold text-neutral-950 tabular-nums">
                                  Edit total {formatPrice(bundleTotal)}
                                </span>
                              </div>

                              {/* Product Cards */}
                              <div className="space-y-2">
                                {msg.recommendedProducts.map((product) => {
                                  const itemKey = `${msg.id}-${product.id}`;
                                  const isAdded = Boolean(addedIds[itemKey]);
                                  const inBagQty = getCartQuantity(product.id);
                                  const wishlisted = isProductWishlisted(product.id);
                                  const imgSrc = product.image || product.image_url;
                                  const priceNum = Number(product.price || 0);
                                  const origPriceNum = product.originalPrice
                                    ? Number(product.originalPrice)
                                    : null;

                                  return (
                                    <div
                                      key={product.id}
                                      className="group rounded-xl bg-white border border-neutral-200/80 hover:border-neutral-950 p-2.5 transition-colors flex gap-3"
                                    >
                                      {/* Portrait Thumbnail */}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setIsOpen(false);
                                          navigate(
                                            `/products?search=${encodeURIComponent(product.name)}`
                                          );
                                        }}
                                        className="relative w-16 h-20 rounded-lg overflow-hidden bg-neutral-100 shrink-0 cursor-pointer"
                                        aria-label={`View ${product.name} in collection`}
                                      >
                                        {imgSrc ? (
                                          <img
                                            src={imgSrc}
                                            alt={product.name}
                                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                          />
                                        ) : (
                                          <div className="w-full h-full bg-neutral-100" />
                                        )}
                                      </button>

                                      {/* Product Details & Controls */}
                                      <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                                        <div>
                                          <div className="flex items-center justify-between gap-2">
                                            <span className="text-[11px] font-medium text-neutral-500 truncate">
                                              {product.category}
                                            </span>
                                            {product.rating && (
                                              <span className="inline-flex items-center gap-0.5 text-[11px] text-neutral-500 tabular-nums shrink-0">
                                                <Star className="w-3 h-3 fill-neutral-900 text-neutral-900" />
                                                {Number(product.rating).toFixed(1)}
                                              </span>
                                            )}
                                          </div>
                                          <p className="text-[13px] font-semibold text-neutral-950 truncate mt-0.5">
                                            {product.name}
                                          </p>
                                        </div>

                                        <div className="flex items-center justify-between gap-2 mt-2">
                                          <div className="flex items-baseline gap-1.5 tabular-nums">
                                            <span className="text-[13px] font-semibold text-neutral-950">
                                              {formatPrice(priceNum)}
                                            </span>
                                            {origPriceNum && origPriceNum > priceNum && (
                                              <span className="text-[11px] text-neutral-400 line-through">
                                                {formatPrice(origPriceNum, { compact: true })}
                                              </span>
                                            )}
                                          </div>

                                          <div className="flex items-center gap-1 shrink-0">
                                            <button
                                              type="button"
                                              onClick={() => handleToggleWishlist(product)}
                                              aria-label={
                                                wishlisted
                                                  ? `Remove ${product.name} from wishlist`
                                                  : `Save ${product.name} to wishlist`
                                              }
                                              title={wishlisted ? 'Saved in reserve' : 'Save to reserve'}
                                              className={`w-8 h-8 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
                                                wishlisted
                                                  ? 'border-neutral-950 bg-neutral-950 text-white'
                                                  : 'border-neutral-200 bg-white text-neutral-500 hover:border-neutral-950 hover:text-neutral-950'
                                              }`}
                                            >
                                              <Heart
                                                className={`w-3.5 h-3.5 ${
                                                  wishlisted ? 'fill-current' : ''
                                                }`}
                                              />
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => {
                                                setIsOpen(false);
                                                navigate(
                                                  `/products?search=${encodeURIComponent(
                                                    product.name
                                                  )}`
                                                );
                                              }}
                                              aria-label={`Inspect ${product.name}`}
                                              title="View piece"
                                              className="w-8 h-8 rounded-lg border border-neutral-200 bg-white text-neutral-500 hover:border-neutral-950 hover:text-neutral-950 flex items-center justify-center transition-colors cursor-pointer"
                                            >
                                              <ArrowUpRight className="w-3.5 h-3.5" />
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => handleAddSingle(product, itemKey)}
                                              className={`h-8 px-2.5 rounded-lg text-xs font-medium transition-colors inline-flex items-center gap-1.5 cursor-pointer tabular-nums ${
                                                isAdded
                                                  ? 'bg-neutral-800 text-white'
                                                  : 'bg-neutral-950 text-white hover:bg-neutral-800'
                                              }`}
                                            >
                                              {isAdded ? (
                                                <>
                                                  <Check className="w-3.5 h-3.5" />
                                                  <span>Added</span>
                                                </>
                                              ) : inBagQty > 0 ? (
                                                <>
                                                  <ShoppingBag className="w-3.5 h-3.5" />
                                                  <span>In bag ({inBagQty})</span>
                                                </>
                                              ) : (
                                                <>
                                                  <ShoppingBag className="w-3.5 h-3.5" />
                                                  <span>Add</span>
                                                </>
                                              )}
                                            </button>
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>

                              {/* 1-Click Complete Edit Action */}
                              {msg.recommendedProducts.length > 1 && (
                                <div className="flex items-center gap-2 pt-0.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleAddAllToCart(msg.recommendedProducts, bundleKey)
                                    }
                                    className={`flex-1 py-2.5 px-3.5 rounded-xl text-xs font-medium transition-colors flex items-center justify-center gap-2 cursor-pointer tabular-nums ${
                                      isBundleAdded
                                        ? 'bg-neutral-950 text-white'
                                        : 'bg-white border border-neutral-950 text-neutral-950 hover:bg-neutral-950 hover:text-white'
                                    }`}
                                  >
                                    {isBundleAdded ? (
                                      <>
                                        <Check className="w-3.5 h-3.5" />
                                        <span>Complete edit added to bag</span>
                                      </>
                                    ) : (
                                      <>
                                        <ShoppingBag className="w-3.5 h-3.5" />
                                        <span>
                                          Add all {msg.recommendedProducts.length} pieces · $
                                          {bundleTotal.toFixed(0)}
                                        </span>
                                      </>
                                    )}
                                  </button>

                                  {isBundleAdded && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setIsOpen(false);
                                        navigate('/cart');
                                      }}
                                      className="py-2.5 px-3.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 text-neutral-950 text-xs font-medium transition-colors shrink-0 cursor-pointer"
                                    >
                                      View bag
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Contextual Follow-Up Chips (Latest Assistant Reply Only) */}
                          {isLatest &&
                            msg.role === 'assistant' &&
                            !msg.isError &&
                            !loading && (
                              <div className="mt-3 flex flex-wrap gap-1.5">
                                {(msg.followUps || FOLLOW_UP_SUGGESTIONS).map((chip) => (
                                  <button
                                    key={chip}
                                    type="button"
                                    onClick={() => handleSendMessage(chip)}
                                    className="px-3 py-1.5 rounded-full bg-white hover:bg-neutral-950 text-neutral-600 hover:text-white border border-neutral-200 hover:border-neutral-950 text-xs font-medium transition-colors cursor-pointer"
                                  >
                                    {chip}
                                  </button>
                                ))}
                              </div>
                            )}
                        </motion.div>
                      );
                    })}

                    {/* Editorial Thinking Indicator */}
                    {loading && (
                      <motion.div
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="flex flex-col items-start"
                      >
                        <div className="flex items-center gap-2 mb-1.5">
                          <span
                            className="w-5 h-5 rounded-md bg-neutral-950 text-white flex items-center justify-center"
                            aria-hidden="true"
                          >
                            <Sparkles className="w-3 h-3" />
                          </span>
                          <span className="text-xs font-medium text-neutral-500">
                            Zion Stylist
                          </span>
                        </div>
                        <div className="px-4 py-3 rounded-2xl rounded-tl-sm bg-neutral-50 border border-neutral-200/80 flex items-center gap-3">
                          <div className="flex items-center gap-1" aria-hidden="true">
                            {[0, 1, 2].map((dot) => (
                              <span
                                key={dot}
                                className="w-1.5 h-1.5 rounded-full bg-neutral-900 animate-pulse"
                                style={{ animationDelay: `${dot * 180}ms` }}
                              />
                            ))}
                          </div>
                          <span className="text-xs text-neutral-600">{loadingStage}</span>
                        </div>
                      </motion.div>
                    )}
                  </div>
                )}
              </div>

              {/* Modern Unified Composer Bar */}
              <div className="px-4 pt-3 pb-4 border-t border-neutral-200/80 bg-white shrink-0">
                {/* Pending Inspiration Image Preview Chip */}
                {attachedImage && (
                  <div className="mb-2.5 flex items-center justify-between gap-2.5 p-2 rounded-xl bg-neutral-50 border border-neutral-200">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <img
                        src={attachedImage.previewUrl}
                        alt="Attached reference"
                        className="w-10 h-10 rounded-lg object-cover shrink-0 bg-neutral-200"
                      />
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-neutral-900 truncate">
                          {attachedImage.name}
                        </p>
                        <p className="text-[11px] text-neutral-500">
                          Visual reference ready
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachedImage(null)}
                      aria-label="Remove attached image"
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-neutral-400 hover:text-neutral-950 hover:bg-neutral-200/70 transition-colors shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSendMessage();
                  }}
                  className="flex items-end gap-2 rounded-2xl bg-neutral-50 focus-within:bg-white border border-neutral-200 focus-within:border-neutral-950 focus-within:ring-2 focus-within:ring-neutral-950/10 p-1.5 pl-2 transition-[background-color,border-color,box-shadow]"
                >
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach an outfit reference photo"
                    aria-label="Attach outfit reference photo"
                    className="w-9 h-9 rounded-xl flex items-center justify-center text-neutral-500 hover:text-neutral-950 hover:bg-neutral-200/60 disabled:opacity-40 transition-colors shrink-0 cursor-pointer"
                  >
                    <ImagePlus className="w-4 h-4" />
                  </button>

                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    placeholder="Describe an occasion, fit, or budget..."
                    aria-label="Message Zion Stylist"
                    className="flex-1 bg-transparent border-0 shadow-none ring-0 focus:ring-0 focus:border-0 focus:outline-none px-1 py-2 text-sm leading-5 text-neutral-950 placeholder:text-neutral-400 resize-none overflow-hidden max-h-[108px] zion-chat-scroll"
                  />

                  <button
                    type="submit"
                    disabled={loading || (!input.trim() && !attachedImage)}
                    aria-label="Send message"
                    className="w-9 h-9 rounded-xl bg-neutral-950 text-white hover:bg-neutral-800 disabled:bg-neutral-200 disabled:text-neutral-400 transition-colors flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ArrowUp className="w-4 h-4" strokeWidth={2.25} />
                  </button>
                </form>

                <div className="hidden sm:flex items-center justify-between mt-2 px-1 text-[11px] text-neutral-400">
                  <span>Enter to send · Shift+Enter for new line</span>
                  <span>Esc to close</span>
                </div>
              </div>
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}

export default ZionShoppingAssistant;
