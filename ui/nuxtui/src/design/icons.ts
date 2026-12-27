/**
 * Single icon registry for ui/nuxtui. One collection: lucide via
 * @iconify-json/lucide. Components pass registry values to UIcon `name` and
 * Nuxt UI `icon`/`trailing-icon` props instead of inline icon strings; extend
 * only when a surface needs a new glyph.
 */
export const icons = {
  // Dismiss / navigation
  close: 'i-lucide-x',
  chevronDown: 'i-lucide-chevron-down',
  chevronUp: 'i-lucide-chevron-up',
  chevronLeft: 'i-lucide-chevron-left',
  chevronRight: 'i-lucide-chevron-right',
  plus: 'i-lucide-plus',
  upload: 'i-lucide-upload',
  download: 'i-lucide-download',
  menu: 'i-lucide-menu',

  // Panel toggles / window chrome
  panelLeftOpen: 'i-lucide-panel-left-open',
  panelLeftClose: 'i-lucide-panel-left-close',
  panelRightOpen: 'i-lucide-panel-right-open',
  panelRightClose: 'i-lucide-panel-right-close',
  popout: 'i-lucide-square-arrow-out-up-right',
  float: 'i-lucide-picture-in-picture-2',
  dock: 'i-lucide-panel-left-dashed',

  // Shell controls
  settings: 'i-lucide-settings',
  sun: 'i-lucide-sun',
  moon: 'i-lucide-moon',
  monitor: 'i-lucide-monitor',
  dragHandle: 'i-lucide-grip-vertical',
  ellipsis: 'i-lucide-ellipsis',
  alertCircle: 'i-lucide-circle-alert',
  search: 'i-lucide-search',
  command: 'i-lucide-command',
  bug: 'i-lucide-bug',
  circleHelp: 'i-lucide-circle-help',
  refreshCw: 'i-lucide-refresh-cw',
  activity: 'i-lucide-activity',
  trash: 'i-lucide-trash',
  star: 'i-lucide-star',
  tag: 'i-lucide-tag',
  loading: 'i-lucide-loader-circle',
  user: 'i-lucide-user',
  logIn: 'i-lucide-log-in',
  logOut: 'i-lucide-log-out',

  // Chat / turns / composer
  copy: 'i-lucide-copy',
  check: 'i-lucide-check',
  palette: 'i-lucide-palette',
  clock: 'i-lucide-clock',
  pencil: 'i-lucide-pencil',
  branch: 'i-lucide-git-branch',
  send: 'i-lucide-send',
  stop: 'i-lucide-square',
  rotateCcw: 'i-lucide-rotate-ccw',
  pause: 'i-lucide-pause',
  play: 'i-lucide-play',
  readAloud: 'i-lucide-volume-2',
  stopReading: 'i-lucide-volume-x',
  dictate: 'i-lucide-mic',
  draftMessage: 'i-lucide-wand-sparkles',
  messageSquare: 'i-lucide-message-square',
  messagesSquare: 'i-lucide-messages-square',
  newReply: 'i-lucide-message-square-plus',
  list: 'i-lucide-list',
  grid: 'i-lucide-layout-grid',
  pin: 'i-lucide-pin',
  pinOff: 'i-lucide-pin-off',
  history: 'i-lucide-history',
  scrollText: 'i-lucide-scroll-text',
  circleDashed: 'i-lucide-circle-dashed',
  arrowDown: 'i-lucide-arrow-down',
  chevronsDown: 'i-lucide-chevrons-down',
  chevronsUp: 'i-lucide-chevrons-up',
  eye: 'i-lucide-eye',
  eyeOff: 'i-lucide-eye-off',
  image: 'i-lucide-image',
  globe: 'i-lucide-globe',
  book: 'i-lucide-book-open',
  users: 'i-lucide-users',
  info: 'i-lucide-info',
  warning: 'i-lucide-triangle-alert',
  help: 'i-lucide-circle-help',
  readingWidth: 'i-lucide-move-horizontal',
  plug: 'i-lucide-plug',
  tools: 'i-lucide-wrench',
} as const;

export type IconName = keyof typeof icons;
export type IconRef = (typeof icons)[IconName];
