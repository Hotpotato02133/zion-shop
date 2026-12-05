import React from 'react'
import zionLogoBlack from '../assets/zion-logo-black.png'
import zionLogoWhite from '../assets/zion-logo-white.png'

/**
 * Reusable ZION brand logo component.
 *
 * Variants:
 * - "black": dark ink logo for light surfaces
 * - "white": light ink logo for dark surfaces
 * - "auto": switches between black (light mode) and white (Tailwind dark mode)
 */
const BrandLogo = ({
  variant = 'black',
  className = 'h-9',
  alt = 'Zion | Shop',
  ...props
}) => {
  const baseClass = `w-auto object-contain select-none shrink-0 ${className}`

  if (variant === 'auto') {
    return (
      <>
        <img
          src={zionLogoBlack}
          alt={alt}
          draggable={false}
          className={`${baseClass} block dark:hidden`}
          {...props}
        />
        <img
          src={zionLogoWhite}
          alt={alt}
          draggable={false}
          className={`${baseClass} hidden dark:block`}
          {...props}
        />
      </>
    )
  }

  return (
    <img
      src={variant === 'white' ? zionLogoWhite : zionLogoBlack}
      alt={alt}
      draggable={false}
      className={baseClass}
      {...props}
    />
  )
}

export default BrandLogo
