# Nuxt UI component index (A-H)

Installed package: `@nuxt/ui` 4.13.3. Components are explicitly imported in this project; use named slots to compose content and consult component declarations for full types. Components I-Z: [nuxtui-i-z.md](nuxtui-i-z.md).

Props are summarized by their primary purpose (not exhaustive); `-` means none.

| Component | Purpose | Key props | Named slots |
|---|---|---|---|
| Accordion | Groups collapsible sections so users can reveal details on demand. | label, icon, trailingIcon, slot, content, value, disabled, ui, as, items | - |
| Alert | Displays a concise status, warning, or error message. | as, title, description, icon, avatar, color, variant, orientation, actions, close | - |
| App | Provides the app-level Nuxt UI context and shared providers. | tooltip, toaster, locale, portal, props, expose, attrs, slots, emit, __ctx | - |
| AuthForm | Renders a configurable authentication form. | name, type, otp, as, icon, title, description, fields, providers, separator | - |
| Avatar | Shows a person or entity image with fallbacks. | as, src, alt, icon, text, size, color, chip, ui, default | - |
| AvatarGroup | Stacks related avatars in a compact group. | as, size, color, max, ui | - |
| Badge | Labels an item with a small status or category marker. | as, label, color, variant, size, square, ui | - |
| Banner | Presents a prominent message across a page or region. | as, id, icon, title, actions, to, target, color, close, closeIcon | - |
| BlogPost | Displays a single editorial post layout. | as, title, description, date, badge, authors, image, orientation, variant, to | - |
| BlogPosts | Arranges multiple editorial posts. | as, posts, orientation, ui, post, props, expose, attrs, slots, emit | - |
| Breadcrumb | Shows the current location in a navigation hierarchy. | label, icon, avatar, slot, ui, as, items, separatorIcon, color, labelKey | - |
| Button | Triggers an action or navigation with styled variants. | label, color, activeColor, variant, activeVariant, size, square, block, loadingAuto, onClick | - |
| Calendar | Displays and selects dates in a calendar grid. | as, type, nextYearIcon, nextYear, nextMonthIcon, nextMonth, prevYearIcon, prevYear, prevMonthIcon, prevMonth | - |
| Card | Groups related content into a bordered surface. | as, title, description, variant, ui | - |
| Carousel | Navigates through a horizontal collection of items. | ui, as, prev, prevIcon, next, nextIcon, arrows, dots, orientation, items | - |
| ChangelogVersion | Shows one release entry in a changelog. | as, title, description, date, badge, authors, image, indicator, to, target | - |
| ChangelogVersions | Arranges release entries into a changelog. | as, versions, indicator, indicatorMotion, ui, version, props, expose, attrs, slots | - |
| Chart | Renders data as a configurable chart. | label, value, color, active, type, data, index, categories, colors, stacked | - |
| ChatAttachment | Displays an attachment associated with a chat message. | as, file, name, type, url, description, status, size, orientation, variant | - |
| ChatMessage | Renders a chat message and its metadata. | as, icon, avatar, variant, color, side, actions, compact, content, ui | - |
| ChatMessages | Arranges a list of chat messages. | messages, status, shouldAutoScroll, shouldScrollToBottom, autoScroll, autoScrollIcon, user, assistant, compact, spacingOffset | - |
| ChatPalette | Provides a palette of chat-related actions or choices. | as, ui | - |
| ChatPrompt | Captures and submits chat prompt input. | text, files, as, placeholder, color, variant, submitOnEnter, status, error, accept | - |
| ChatPromptSubmit | Submits a chat prompt with action controls. | status, icon, color, variant, streamingIcon, streamingColor, streamingVariant, submittedIcon, submittedColor, submittedVariant | - |
| ChatReasoning | Displays reasoning content in a collapsible region. | text, streaming, duration, icon, chevron, chevronIcon, autoOpen, autoCloseDelay, shimmer, ui | - |
| ChatShimmer | Shows an animated chat loading placeholder. | as, text, duration, spread, ui | - |
| ChatTool | Displays a tool call and its result state. | text, suffix, icon, loading, loadingIcon, error, errorIcon, streaming, variant, chevron | - |
| Checkbox | Offers a binary checked or unchecked choice. | as, label, description, color, variant, size, indicator, highlight, icon, indeterminateIcon | - |
| CheckboxGroup | Manages a group of related checkbox choices. | label, description, disabled, value, icon, ui, as, legend, valueKey, labelKey | - |
| Chip | Adds a compact removable or selectable label. | as, text, color, size, position, inset, standalone, ui, show | - |
| Collapsible | Shows or hides a content region. | as, ui, unmountOnHide | - |
| ColorPicker | Selects and edits a color value. | as, throttle, disabled, defaultValue, format, size, ui, modelValue | - |
| CommandPalette | Searches and runs grouped commands. | prefix, label, suffix, description, icon, avatar, chip, kbds, active, loading | - |
| Container | Constrains content width and centers it responsively. | as, ui | - |
| ContextMenu | Opens contextual actions for a target region. | label, description, icon, color, avatar, content, kbds, type, slot, loading | - |
| ContextMenuContent | Defines the menu surface for contextual actions. | items, portal, sub, labelKey, descriptionKey, checkedIcon, loadingIcon, externalIcon, ui, uiOverride | - |
| DashboardGroup | Composes dashboard panels and shared navigation. | as, ui, storage, storageKey, persistent, unit | - |
| DashboardNavbar | Provides dashboard navigation and toolbar chrome. | as, icon, title, toggle, toggleSide, ui | - |
| DashboardPanel | Defines a dashboard content panel. | ui, minSize, resizable | - |
| DashboardResizeHandle | Resizes adjacent dashboard panels. | as, ui | - |
| DashboardSearch | Provides search within a dashboard. | size, close, input, shortcut, fuse, searchDelay, colorMode, ui, open, searchTerm | - |
| DashboardSearchButton | Opens dashboard search. | icon, label, color, variant, collapsed, tooltip, kbds, ui | - |
| DashboardSidebar | Provides dashboard side navigation. | mode, menu, toggle, toggleSide, autoClose, ui, props, expose, attrs, slots | - |
| DashboardSidebarCollapse | Collapses or expands the dashboard sidebar. | color, variant, side, ui | - |
| DashboardSidebarToggle | Toggles dashboard sidebar visibility. | color, variant, side, ui | - |
| DashboardToolbar | Groups dashboard-level actions. | as, ui | - |
| Drawer | Displays a modal panel attached to a screen edge. | as, title, description, inset, content, overlay, handle, portal, nested, close | - |
| DropdownMenu | Opens a menu of actions from a trigger. | label, description, icon, color, avatar, content, kbds, type, slot, loading | - |
| DropdownMenuContent | Defines dropdown menu content and behavior. | items, portal, sub, labelKey, descriptionKey, checkedIcon, loadingIcon, externalIcon, size, filter | - |
| Editor | Provides a rich-text editing surface. | as, modelValue, contentType, starterKit, placeholder, markdown, image, mention, handlers, ui | - |
| EditorDragHandle | Adds draggable block controls to an editor. | icon, color, variant, options, editor, ui, nodeChange, hover, onNodeChange, onHover | - |
| EditorEmojiMenu | Offers emoji choices in an editor. | name, emoji, shortcodes, tags, group, fallbackImage, size, items, ui, props | - |
| EditorMentionMenu | Offers mention suggestions in an editor. | label, description, icon, avatar, disabled, size, items, ui, props, expose | - |
| EditorSuggestionMenu | Displays contextual editor suggestions. | type, label, description, icon, disabled, size, items, ui, props, expose | - |
| EditorToolbar | Groups rich-text editing actions. | as, color, variant, activeColor, activeVariant, size, items, editor, ui, layout | - |
| Empty | Shows a clear empty-state message and actions. | as, icon, avatar, loading, loadingIcon, title, description, actions, variant, size | - |
| Error | Presents an error page or error state. | as, icon, error, redirect, clear, ui | - |
| FieldGroup | Groups related form controls visually. | as, size, orientation, ui | - |
| FileUpload | Selects and uploads files. | name, size, type, avatar, as, id, icon, label, description, color | - |
| Footer | Provides page footer content and links. | as, ui | - |
| FooterColumns | Arranges footer links into columns. | label, icon, ui, children, as, columns, link, active, props, expose | - |
| Form | Coordinates validation and submission for form fields. | id, schema, state, validate, validateOn, disabled, name, validateOnInputDelay, transform, nested | - |
| FormField | Labels, describes, and validates a form control. | as, name, errorPattern, label, description, help, error, hint, size, required | - |
| Header | Provides page header content and actions. | as, title, to, mode, menu, toggle, toggleSide, autoClose, ui, props | - |
