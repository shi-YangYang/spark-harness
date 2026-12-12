import type { ThemeTokenOverrides } from '@deepseek-ai/dsh-client-ui-theme/client'

const pair = (light: string, dark: string) => ({ light, dark })

// The raw spark.svg pigments work well on chart marks. For small type and
// controls use deeper burnt orange on paper, lighter apricot on charcoal.
const flame = { red: '#ef3d24', orange: '#ff6d0c', honey: '#ffa914' }
const accent = pair('#a13c08', '#ffae69')
const action = pair('#bf4808', '#ff9547')
const hover = pair('#a13904', '#ffb366')
const onAction = pair('#ffffff', '#281b12')
const selected = pair('#ffe9d3', '#4c3322')
const surface = pair('#ffffff', '#2d2b29')
const inset = pair('#f5f1eb', '#383532')
const linen = pair('#f7f3ed', '#201f1e')
const warning = pair('#7d5a00', '#ffd16b')

export const emberTokens: ThemeTokenOverrides = {
  '--dsw-alias-bg-base': pair('#fffdf9', '#191817'),
  '--dsw-alias-bg-layer-1': pair('#ffffff', '#242321'),
  '--dsw-alias-bg-layer-2': pair('#fffcf8', '#292725'),
  '--dsw-alias-bg-layer-3': surface,
  '--dsw-alias-bg-module-platform': inset,
  '--dsw-alias-bg-multi-select': inset,
  '--dsw-alias-settings-card-fill': surface,
  '--dsw-alias-card-fill': linen,
  '--dsw-alias-card-fill-hover': inset,
  '--dsw-specific-sidebar-fill': linen,
  '--dsw-specific-input-major': surface,
  '--dsw-specific-selector': inset,
  '--dsw-menu-surface-fill': pair('#fffdfaeb', '#302d2bea'),
  '--dsw-alias-menu-group-header-fill': pair('#fffdfaf5', '#302d2bf5'),
  '--dsw-alias-border-l1': pair('#4a2c1110', '#ffe9cf12'),
  '--dsw-alias-border-l2': pair('#4a2c1122', '#ffe9cf24'),
  '--dsw-alias-border-l3': pair('#4a2c112c', '#ffe9cf31'),
  '--dsw-alias-border-l4': pair('#4a2c1138', '#ffe9cf40'),
  '--dsw-alias-label-primary': pair('#292521', '#faf5ee'),
  '--dsw-alias-label-secondary': pair('#615a53', '#d0c7bc'),
  '--dsw-alias-label-tertiary': pair('#70675f', '#beb4a9'),
  '--dsw-alias-label-caption': pair('#766d64', '#afa498'),
  '--dsw-alias-label-dimmed': pair('#a49b91', '#82786e'),
  '--dsw-alias-label-primary-dimmed': pair('#38332f', '#ebe4db'),
  '--dsw-alias-menu-icon': pair('#47403a', '#ebe4db'),

  // Primary buttons and switches use brand-primary + primary-foreground;
  // the native composer instead pairs button-info-fill with label-on-color.
  '--dsw-alias-brand-primary': action,
  '--dsw-alias-label-primary-foreground': onAction,
  '--dsw-alias-button-primary-hover': hover,
  '--dsw-alias-button-info-fill': action,
  '--dsw-alias-button-info-hover': hover,
  '--dsw-alias-label-on-color': onAction,
  '--dsw-alias-button-elevated-fill': surface,
  '--dsw-alias-button-floating-fill': surface,
  '--dsw-alias-button-floating-hover': inset,
  '--dsw-alias-button-ghost-active-fill': selected,
  '--dsw-alias-button-ghost-active-hover': pair('#ffdfbf', '#603d22'),
  '--dsw-alias-button-ghost-active-border': pair('#c06629', '#e89556'),
  '--dsw-alias-interactive-bg-hover': pair('#b94d0916', '#ffb2691f'),
  '--dsw-alias-interactive-bg-hover-solid': pair('#efe7dd', '#45403b'),
  '--dsw-alias-interactive-bg-hover-accent': pair('#b94d092d', '#ffb26940'),
  '--dsw-alias-interactive-bg-active': pair('#b94d0924', '#ffb26930'),
  '--dsw-alias-appearance-selected-border': action,
  '--dsw-alias-border-selected': action,
  '--dsw-specific-sidebar-nav-item-active': selected,
  '--dsw-specific-sidebar-nav-item-active-accent': selected,
  '--dsw-alias-bg-document-selection': pair('#ffa91447', '#ff853d54'),
  '--dsw-alias-state-business-primary': accent,
  '--dsw-alias-state-business-tertiary': selected,
  '--dsw-alias-label-primary-bluish': accent,
  '--dsw-alias-brand-primary-new-colorprimary-new-color': accent,
  '--dsw-alias-link': accent,
  '--dsw-alias-trajectory-accent': accent,
  '--dsw-alias-toast-action': pair('#ffba72', '#ffca88'),
  '--dsw-alias-label-deep-diving': accent,
  '--dsw-alias-label-deep-diving-shimmer': pair('#6f2806', '#ffe2b0'),
  '--dsw-specific-bubble': pair('#ffeedf', '#432f21'),
  '--dsw-specific-bubble-highlight': pair('#ffd6af', '#674325'),
  '--dsw-alias-markdown-code-block': linen,
  '--dsw-alias-markdown-code-block-banner': inset,
  '--dsw-alias-markdown-inline-code': inset,
  '--dsw-alias-markdown-citation': inset,

  '--dsw-alias-state-error-primary': pair('#b51b41', '#ff8f9c'),
  '--dsw-alias-state-error-secondary': pair('#901237', '#ffb5bf'),
  '--dsw-alias-state-success-primary': pair('#116748', '#68d6ad'),
  '--dsw-alias-state-warn-primary': warning,
  '--dsw-alias-state-warn-label': warning,
  '--dsw-alias-chart-messages': pair(flame.red, flame.orange),
  '--dsw-alias-chart-tools': pair(flame.honey, flame.honey),
  '--dsw-alias-chart-system': pair('#65554a', '#e3d6c8'),
}
