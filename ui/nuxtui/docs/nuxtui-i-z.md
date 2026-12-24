# Nuxt UI component index (I-Z)

Continues [nuxtui.md](nuxtui.md), which states the installed package and usage rules.

Props are summarized by their primary purpose (not exhaustive); `-` means none.

| Component | Purpose | Key props | Named slots |
|---|---|---|---|
| Icon | Renders an icon by name. | name, mode, size, customize | - |
| Input | Accepts a single-line text value. | as, id, name, type, placeholder, color, variant, size, required, autocomplete | - |
| InputDate | Accepts a date value with date-oriented controls. | as, color, variant, size, highlight, fixed, autofocus, autofocusDelay, separatorIcon, range | - |
| InputMenu | Combines text input with a selectable menu. | label, description, icon, avatar, chip, type, disabled, onSelect, ui, as | - |
| InputNumber | Accepts and adjusts numeric values. | optional, as, placeholder, color, variant, size, highlight, fixed, orientation, increment | - |
| InputRating | Collects a rating value. | as, id, readonly, icon, emptyIcon, color, size, orientation, ui, change | - |
| InputTags | Edits a list of tag values. | as, placeholder, maxLength, color, variant, size, autofocus, autofocusDelay, deleteIcon, highlight | - |
| InputTime | Accepts a time value. | as, color, variant, size, highlight, fixed, autofocus, autofocusDelay, separatorIcon, range | - |
| Kbd | Displays keyboard shortcut text. | as, value, color, variant, size, ui | - |
| Link | Navigates to a URL with Nuxt UI styling. | to, href, external, target, rel, noRel, prefetchedClass, prefetch, prefetchOn, noPrefetch | - |
| LinkBase | Provides shared accessible link behavior. | as, type, disabled, onClick, href, navigate, target, rel, active, isExternal | - |
| Listbox | Selects one or more items from a list. | label, description, icon, avatar, chip, type, disabled, onSelect, ui, id | - |
| Main | Defines the main content landmark. | as, ui | - |
| Marquee | Continuously scrolls a row of content. | as, pauseOnHover, reverse, orientation, repeat, overlay, ui | - |
| Modal | Displays a dialog above the current page. | title, description, content, overlay, scrollable, transition, fullscreen, portal, close, closeIcon | - |
| NavigationMenu | Builds an accessible navigation menu. | description, label, icon, avatar, badge, chip, tooltip, popover, trailingIcon, type | - |
| OverlayProvider | Hosts shared overlay infrastructure. | - | - |
| Page | Provides a responsive page layout shell. | as, ui | - |
| PageAnchors | Shows in-page section navigation. | label, icon, ui, as, links, link, active, props, expose, attrs | - |
| PageAside | Provides an aside region in a page layout. | as, ui | - |
| PageBody | Defines the primary body region of a page. | as, ui | - |
| PageCTA | Highlights a call to action. | as, title, description, orientation, reverse, variant, links, ui | - |
| PageCard | Shows a card within a page composition. | as, icon, title, description, orientation, reverse, highlight, highlightColor, spotlight, spotlightColor | - |
| PageColumns | Arranges page content into columns. | as, ui | - |
| PageFeature | Presents a feature with supporting content. | as, icon, title, description, orientation, to, target, onClick, ui | - |
| PageGrid | Arranges page items in a responsive grid. | as, ui | - |
| PageHeader | Provides a page title and header actions. | as, headline, title, description, links, ui | - |
| PageHero | Presents prominent page introduction content. | as, headline, title, description, links, orientation, reverse, ui | - |
| PageLinks | Arranges a collection of page links. | label, icon, ui, as, title, links, link, active, props, expose | - |
| PageList | Displays a structured list of page items. | as, divide, ui | - |
| PageLogos | Shows a collection of organization logos. | src, alt, as, title, items, marquee, ui | - |
| PageSection | Groups a titled section of page content. | as, headline, icon, title, description, links, features, orientation, reverse, ui | - |
| Pagination | Moves through pages of a result set. | as, firstIcon, prevIcon, nextIcon, lastIcon, ellipsisIcon, color, variant, activeColor, activeVariant | - |
| PinInput | Accepts a short segmented code or PIN. | as, color, variant, size, length, autofocus, autofocusDelay, highlight, fixed, separator | - |
| Popover | Shows anchored supplementary content. | mode, content, arrow, portal, reference, dismissible, ui, close, props, expose | - |
| PricingPlan | Presents one pricing option. | title, icon, as, description, badge, billingCycle, billingPeriod, price, discount, features | - |
| PricingPlans | Arranges multiple pricing options. | as, plans, orientation, compact, scale, ui, plan, props, expose, attrs | - |
| PricingTable | Compares features across pricing options. | id, title, tiers, features, as, caption, sections, ui, tier, props | - |
| Progress | Shows completion or loading progress. | as, max, status, inverted, size, color, orientation, animation, ui, modelValue | - |
| ProgressGroup | Groups related progress indicators. | label, icon, value, color, slot, ui, as, items, max, status | - |
| RadioGroup | Selects one option from a set. | label, description, disabled, value, icon, ui, as, legend, valueKey, labelKey | - |
| ScrollArea | Provides a styled, controlled scrolling region. | getScrollElement, estimateSize, lanes, skipMeasurement, as, orientation, items, virtualize, shadow, ui | - |
| Select | Selects a value from a compact list. | label, description, icon, avatar, chip, type, value, disabled, onSelect, ui | - |
| SelectMenu | Searches and selects from a menu of options. | label, description, icon, avatar, chip, type, disabled, onSelect, ui, id | - |
| Separator | Separates related content visually and semantically. | as, label, icon, avatar, color, size, type, orientation, position, ui | - |
| Sidebar | Provides navigation or supporting content beside a main region. | as, variant, collapsible, side, title, description, close, closeIcon, rail, transition | - |
| Skeleton | Reserves space with a loading placeholder. | as, ui, default | - |
| Slideover | Displays a modal panel that slides over the page. | title, description, content, overlay, transition, side, inset, portal, close, closeIcon | - |
| Slider | Selects a numeric value within a range. | as, size, color, orientation, tooltip, defaultValue, ui, change, props, expose | - |
| Splitter | Divides and resizes adjacent regions. | id, slot, ui, as, orientation, items, disabled, layout, collapse, expand | - |
| Stepper | Guides users through ordered steps. | slot, value, title, description, icon, content, disabled, ui, as, items | - |
| Switch | Toggles a setting on or off. | as, color, size, highlight, loading, loadingIcon, checkedIcon, uncheckedIcon, label, description | - |
| Table | Displays structured data in rows and columns. | state, onStateChange, renderFallbackValue, as, data, columns, caption, meta, virtualize, empty | - |
| Tabs | Switches between related content panels. | label, icon, avatar, badge, slot, content, value, disabled, ui, as | - |
| Textarea | Accepts multi-line text. | as, id, name, placeholder, color, variant, size, required, autofocus, autofocusDelay | - |
| Theme | Applies shared theme context and customization. | props, ui | - |
| Timeline | Shows events in chronological order. | date, title, description, icon, avatar, value, slot, ui, as, items | - |
| Toast | Shows a temporary feedback notification. | as, title, description, icon, avatar, color, orientation, close, closeIcon, actions | - |
| Toaster | Hosts and manages toast notifications. | position, expand, progress, portal, max, ui, duration | - |
| Toggle | Switches a button-like control between states. | id, color, variant, activeColor, activeVariant, change, onChange, modelValue | - |
| ToggleGroup | Selects one or more options as toggles. | value, as, items, color, variant, activeColor, activeVariant, size, orientation, attached | - |
| Tooltip | Shows brief contextual help on hover or focus. | text, kbds, content, arrow, portal, reference, ui | - |
| Tree | Displays hierarchical, expandable items. | icon, label, trailingIcon, defaultExpanded, disabled, slot, children, onToggle, onSelect, ui | - |
| User | Shows a user identity with name and avatar. | as, name, description, avatar, chip, size, orientation, to, target, onClick | - |
