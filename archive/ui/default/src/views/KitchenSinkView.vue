<script setup lang="ts">
// Dev-only kitchen sink: exercises every vendor component in its real UI role.
// Chart is intentionally omitted (openvue/chart needs uninstalled chart.js).
// OverlayPanel in OpenVue 1.2.0 is a deprecated alias of Popover; the Popover
// example below covers that role.
import { computed, ref } from 'vue';
import {
  Accordion,
  AccordionContent,
  AccordionHeader,
  AccordionPanel,
  AutoComplete,
  Avatar,
  Badge,
  Breadcrumb,
  Button,
  Card,
  Checkbox,
  Chip,
  Column,
  ContextMenu,
  DataTable,
  DatePicker,
  Dialog,
  Divider,
  Drawer,
  Fieldset,
  FileUpload,
  InlineMessage,
  InputNumber,
  InputText,
  Listbox,
  Menubar,
  Menu,
  Message,
  MultiSelect,
  Paginator,
  Panel,
  PanelMenu,
  Password,
  Popover,
  ProgressBar,
  ProgressSpinner,
  RadioButton,
  ScrollPanel,
  Select,
  SelectButton,
  Skeleton,
  Splitter,
  SplitterPanel,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
  Textarea,
  TieredMenu,
  ToggleSwitch,
  Toolbar,
  Tree,
  TreeTable,
  VirtualScroller,
  useConfirm,
  useToast,
} from 'openvue';
import type { MenuItem } from 'openvue/menuitem';
import type { TreeNode } from 'openvue/treenode';
import type { FileUploadSelectEvent } from 'openvue/fileupload';
import { CheckIcon, PlusIcon, RefreshIcon, SearchIcon, StarIcon } from '@/design';

interface KitchenRow {
  id: string;
  title: string;
  keywords: string;
  category: string;
  enabled: boolean;
  updated: string;
}

const toast = useToast();
const confirm = useConfirm();

function notify(
  severity: 'success' | 'info' | 'warn' | 'error',
  summary: string,
  detail?: string,
): void {
  toast.add({ severity, summary, detail, life: 3000 });
}

// --- DataTable + row actions ------------------------------------------------

const entries = ref<KitchenRow[]>([
  { id: 'e1', title: 'The Cellar Door', keywords: 'cellar, key', category: 'Place', enabled: true, updated: '2026-12-01' },
  { id: 'e2', title: 'The Silver Key', keywords: 'key, rumor', category: 'Item', enabled: true, updated: '2026-12-01' },
  { id: 'e3', title: 'Mara the Innkeeper', keywords: 'mara, inn', category: 'Cast', enabled: true, updated: '2026-12-02' },
  { id: 'e4', title: 'Rain on the Trade Road', keywords: 'rain, storm', category: 'Event', enabled: false, updated: '2026-12-02' },
  { id: 'e5', title: 'Ember Tavern', keywords: 'tavern, firelight', category: 'Place', enabled: true, updated: '2026-12-03' },
  { id: 'e6', title: 'Old Trade Road', keywords: 'road, travel', category: 'Place', enabled: true, updated: '2026-12-03' },
  { id: 'e7', title: 'Lantern Oil', keywords: 'lamp, oil', category: 'Item', enabled: true, updated: '2026-12-04' },
  { id: 'e8', title: 'The Long Winter', keywords: 'winter, snow', category: 'Event', enabled: false, updated: '2026-12-04' },
  { id: 'e9', title: 'Traveller Persona', keywords: 'traveller, persona', category: 'Cast', enabled: true, updated: '2026-12-05' },
  { id: 'e10', title: 'Hearth Rules', keywords: 'rules, house', category: 'Lore', enabled: true, updated: '2026-12-05' },
  { id: 'e11', title: 'Cellar Tunnel', keywords: 'tunnel, secret', category: 'Place', enabled: true, updated: '2026-12-06' },
  { id: 'e12', title: 'Copper Coin', keywords: 'coin, trade', category: 'Item', enabled: true, updated: '2026-12-06' },
]);

const selectedRows = ref<KitchenRow[]>([]);
const first = ref(0);
const pageSize = ref(5);

const rowMenu = ref<InstanceType<typeof Menu> | null>(null);
const rowMenuTarget = ref<KitchenRow | null>(null);

function openRowMenu(event: Event, row: KitchenRow): void {
  rowMenuTarget.value = row;
  rowMenu.value?.toggle(event);
}

const rowMenuItems = computed<MenuItem[]>(() => {
  const target = rowMenuTarget.value;
  return [
    {
      label: 'Edit entry',
      command: () => openEditDialog(target ?? undefined),
    },
    {
      label: 'Toggle enabled',
      command: () => toggleRow(target?.id),
    },
    { separator: true },
    { label: 'Delete', command: () => confirmDelete(target) },
  ];
});

function toggleRow(id: string | undefined): void {
  if (!id) return;
  entries.value = entries.value.map((row) =>
    row.id === id ? { ...row, enabled: !row.enabled } : row,
  );
}

function confirmDelete(row: KitchenRow | null): void {
  if (!row) return;
  confirm.require({
    header: 'Delete entry',
    message: `Delete "${row.title}" from the sample lorebook?`,
    acceptLabel: 'Delete',
    rejectLabel: 'Cancel',
    acceptProps: { severity: 'danger' },
    accept: () => {
      entries.value = entries.value.filter((entry) => entry.id !== row.id);
      notify('success', 'Entry deleted', row.title);
    },
  });
}

// --- ContextMenu (row right-click actions) ----------------------------------

const contextMenu = ref<InstanceType<typeof ContextMenu> | null>(null);
const contextTarget = ref<KitchenRow | null>(null);

function openContextMenu(event: Event, row: KitchenRow): void {
  contextTarget.value = row;
  contextMenu.value?.show(event);
}

const contextMenuItems = computed<MenuItem[]>(() => {
  const target = contextTarget.value;
  return [
    { label: 'Edit entry', command: () => openEditDialog(target ?? undefined) },
    { label: 'Toggle enabled', command: () => toggleRow(target?.id) },
    { separator: true },
    { label: 'Delete', command: () => confirmDelete(target) },
  ];
});

// --- Dialog / Drawer / Popover ----------------------------------------------

const editVisible = ref(false);
const editTitle = ref('');
const editText = ref('');

function openEditDialog(row?: KitchenRow): void {
  editTitle.value = row?.title ?? '';
  editText.value = row ? `Keywords: ${row.keywords}` : '';
  editVisible.value = true;
}

function saveEdit(): void {
  editVisible.value = false;
  notify('success', 'Entry saved', editTitle.value || 'Untitled');
}

const drawerVisible = ref(false);
const popover = ref<InstanceType<typeof Popover> | null>(null);

function togglePopover(event: Event): void {
  popover.value?.toggle(event);
}

// --- Tabs / Splitter / Tree / TreeTable / FileUpload / DatePicker -----------

const activeTab = ref<string | number>('general');
const dateValue = ref<Date | null>(null);

const selectedFileNames = ref<string[]>([]);
function onFileSelect(event: FileUploadSelectEvent): void {
  const files = Array.isArray(event.files) ? event.files : [];
  selectedFileNames.value = files.map((file: unknown) => {
    if (file && typeof file === 'object' && 'name' in file) {
      return String((file as { name?: unknown }).name ?? 'file');
    }
    return 'file';
  });
}

const treeNodes: TreeNode[] = [
  {
    key: 'book:ember',
    label: 'Ember Tavern (book)',
    children: [
      { key: 'entry:cellar', label: 'The Cellar Door' },
      { key: 'entry:key', label: 'The Silver Key' },
      { key: 'entry:mara', label: 'Mara the Innkeeper' },
    ],
  },
  {
    key: 'book:road',
    label: 'Old Trade Road (book)',
    children: [{ key: 'entry:rain', label: 'Rain on the Trade Road' }],
  },
];
const treeExpanded = { 'book:ember': true };

// --- Inputs / selectors -----------------------------------------------------

const selectValue = ref<string | null>(null);
const selectOptions = [
  { label: 'Place', value: 'place' },
  { label: 'Item', value: 'item' },
  { label: 'Cast', value: 'cast' },
];

const multiValue = ref<string[]>([]);
const multiOptions = [
  { label: 'user', value: 'user' },
  { label: 'party', value: 'party' },
  { label: 'universe', value: 'universe' },
];

const autoValue = ref('');
const autoSuggestions = ['Cellar Door', 'Ember Tavern', 'Silver Key', 'Rainy Evening', 'Lantern Oil'];

const checkboxValue = ref<boolean>(true);
const toggleValue = ref<boolean>(true);

const paginatorFirst = ref(0);
function onPaginatorPage(event: { first?: number }): void {
  paginatorFirst.value = event.first ?? 0;
}

const accordionValue = ref<string | number>('general');
const fieldsetCollapsed = ref(false);
const listboxValue = ref<string | null>(null);
const listboxOptions = [
  { label: 'The Cellar Door', value: 'cellar' },
  { label: 'The Silver Key', value: 'key' },
  { label: 'Mara the Innkeeper', value: 'mara' },
  { label: 'Rain on the Trade Road', value: 'rain' },
];
const selectButtonValue = ref('form');
const selectButtonOptions = [
  { label: 'Form', value: 'form' },
  { label: 'JSON', value: 'json' },
];
const numberValue = ref<number | null>(24);
const radioValue = ref('scene');
const navMenuItems: MenuItem[] = [
  { label: 'Chats', command: () => notify('info', 'Chats') },
  { label: 'Universes', command: () => notify('info', 'Universes') },
  { label: 'Characters', command: () => notify('info', 'Characters') },
  { label: 'Settings', command: () => notify('info', 'Settings') },
];
const panelMenuItems: MenuItem[] = [
  {
    key: 'profile',
    label: 'Profile',
    items: [
      { label: 'Profile', command: () => notify('info', 'Profile') },
      { label: 'Connections', command: () => notify('info', 'Connections') },
    ],
  },
  {
    key: 'system',
    label: 'System',
    items: [{ label: 'Backup', command: () => notify('info', 'Backup') }],
  },
];
const tieredMenuItems: MenuItem[] = [
  {
    label: 'Entry',
    items: [
      { label: 'Edit', command: () => notify('info', 'Edit') },
      { label: 'Duplicate', command: () => notify('info', 'Duplicate') },
    ],
  },
  { label: 'Delete', command: () => notify('warn', 'Delete') },
];
const virtualRows = Array.from({ length: 40 }, (_, index) => ({
  id: `v${index + 1}`,
  label: `Virtual row ${index + 1}`,
}));

const breadcrumbItems: MenuItem[] = [
  { label: 'Library' },
  { label: 'Lorebooks' },
  { label: 'Entries' },
];

function goBreadcrumb(item: MenuItem): void {
  notify('info', 'Breadcrumb', typeof item.label === 'string' ? item.label : '');
}
const breadcrumbHome: MenuItem = { label: 'Home', command: () => notify('info', 'Home') };
</script>

<template>
  <div class="u-grow u-scroll-y" style="padding: 1rem">
    <div class="u-col u-gap-3" style="max-width: 72rem; margin: 0 auto">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <div>
          <h1 style="margin: 0; font-size: 1.25rem">Kitchen sink</h1>
          <p class="u-muted" style="margin: 0">
            Dev route: every OpenVue component in its real role (no Chart).
          </p>
        </div>
        <Breadcrumb :home="breadcrumbHome" :model="breadcrumbItems" aria-label="Sample breadcrumb" @click="goBreadcrumb" />
      </div>

      <!-- Toolbar + buttons + toasts + confirms + dialog/drawer/popover -->
      <Card>
        <template #title>Toolbar, buttons, toasts, dialogs</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Toolbar>
              <template #start>
                <div class="u-flex u-gap-1" style="align-items: center">
                  <Button label="Create" size="small" @click="notify('success', 'Created')" />
                  <Button label="Outlined" size="small" outlined @click="notify('info', 'Outlined')" />
                  <Button label="Text" size="small" text @click="notify('info', 'Text')" />
                  <Button label="Danger" size="small" severity="danger" @click="notify('warn', 'Careful')" />
                </div>
              </template>
              <template #end>
                <div class="u-flex u-gap-1">
                  <Button
                    rounded
                    size="small"
                    aria-label="Add"
                    v-tooltip.top="'Tooltip on icon button (PlusIcon)'"
                    @click="notify('info', 'Add')"
                  >
                    <template #icon><PlusIcon /></template>
                  </Button>
                  <Button
                    rounded
                    text
                    size="small"
                    aria-label="Refresh"
                    v-tooltip.top="'Tooltip on icon button (RefreshIcon)'"
                    @click="notify('info', 'Refresh')"
                  >
                    <template #icon><RefreshIcon /></template>
                  </Button>
                </div>
              </template>
            </Toolbar>

            <div class="u-flex u-gap-2" style="flex-wrap: wrap">
              <Button label="Open dialog" @click="openEditDialog(entries[0])">
                <template #icon><SearchIcon /></template>
              </Button>
              <Button label="Open drawer" severity="secondary" outlined @click="drawerVisible = true" />
              <Button label="Popover" severity="secondary" outlined @click="togglePopover" />
              <Button label="Confirm delete" severity="danger" outlined @click="confirmDelete(entries[0] ?? null)" />
              <Button label="Toast success" size="small" @click="notify('success', 'Saved', 'Detail text')" />
              <Button label="Toast info" size="small" severity="info" @click="notify('info', 'Heads up')" />
              <Button label="Toast error" size="small" severity="danger" @click="notify('error', 'Something failed', 'Recovery hint')" />
            </div>

            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
              <Badge value="3" severity="danger" />
              <Badge value="new" severity="info" />
              <Tag value="Place" />
              <Tag value="user" severity="info" rounded />
              <Avatar label="ET" shape="circle" />
              <Avatar label="MK" shape="square" />
              <Chip label="rainy" />
              <ProgressSpinner strokeWidth="3" style="width: 2rem; height: 2rem" />
              <div style="flex: 1 1 12rem; min-width: 10rem">
                <ProgressBar :value="62" />
              </div>
            </div>

            <div class="u-col u-gap-2">
              <Message severity="info" :closable="false">
                Message: terminal job outcomes and transient results render via Toast; inline
                notices use Message.
              </Message>
              <InlineMessage severity="warn">
                InlineMessage: a compact field-level warning inside a form.
              </InlineMessage>
            </div>

            <Divider />

            <div class="u-col u-gap-2">
              <Skeleton width="40%" height="1rem" />
              <Skeleton width="100%" height="1.5rem" />
              <Skeleton shape="circle" size="2rem" />
            </div>
          </div>
        </template>
      </Card>

      <!-- DataTable -->
      <Card>
        <template #title>DataTable (selection, sort, pagination, row menu)</template>
        <template #content>
          <div class="u-col u-gap-2">
            <DataTable
              v-model:selection="selectedRows"
              v-model:first="first"
              v-model:rows="pageSize"
              :value="entries"
              dataKey="id"
              paginator
              :rowsPerPageOptions="[5, 10]"
              sortMode="single"
              removableSort
              stripedRows
              size="small"
              :pt="{ table: { style: 'min-width: 36rem' } }"
            >
              <Column selectionMode="multiple" headerStyle="width: 3rem" />
              <Column field="title" header="Entry" sortable />
              <Column field="category" header="Category" sortable />
              <Column field="keywords" header="Keywords" />
              <Column field="enabled" header="Enabled" sortable>
                <template #body="{ data }">
                  <Tag
                    :value="(data as KitchenRow).enabled ? 'enabled' : 'disabled'"
                    :severity="(data as KitchenRow).enabled ? 'success' : 'secondary'"
                  />
                </template>
              </Column>
              <Column header="Actions" headerStyle="width: 4rem">
                <template #body="{ data }">
                  <Button
                    text
                    rounded
                    size="small"
                    :aria-label="`Actions for ${(data as KitchenRow).title}`"
                    @click="openRowMenu($event, data as KitchenRow)"
                  >
                    <template #icon><StarIcon /></template>
                  </Button>
                </template>
              </Column>
            </DataTable>
            <Menu ref="rowMenu" :model="rowMenuItems" popup />
            <span class="u-muted" style="font-size: 0.875rem">
              Selected: {{ selectedRows.length }} / page {{ Math.floor(first / pageSize) + 1 }}
            </span>
          </div>
        </template>
      </Card>

      <!-- Context menu -->
      <Card>
        <template #title>ContextMenu (right-click row actions)</template>
        <template #content>
          <div
            class="context-demo"
            tabindex="0"
            @contextmenu.prevent="openContextMenu($event, entries[1] ?? entries[0]!)"
          >
            Right-click here (or use the keyboard context-menu key) to open row actions.
          </div>
          <ContextMenu ref="contextMenu" :model="contextMenuItems" />
        </template>
      </Card>

      <!-- Splitter + Tabs -->
      <Card>
        <template #title>Splitter and Tabs</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Splitter style="height: 10rem">
              <SplitterPanel :size="30" :minSize="15">
                <div style="padding: 0.5rem">List pane (clamped)</div>
              </SplitterPanel>
              <SplitterPanel :size="70">
                <div style="padding: 0.5rem">Detail pane</div>
              </SplitterPanel>
            </Splitter>

            <Tabs v-model:value="activeTab">
              <TabList>
                <Tab value="general">General</Tab>
                <Tab value="party">Party</Tab>
                <Tab value="images">Images</Tab>
              </TabList>
              <TabPanels>
                <TabPanel value="general">
                  <p style="margin: 0.5rem 0">General settings pane.</p>
                </TabPanel>
                <TabPanel value="party">
                  <p style="margin: 0.5rem 0">Party settings pane.</p>
                </TabPanel>
                <TabPanel value="images">
                  <p style="margin: 0.5rem 0">Images settings pane.</p>
                </TabPanel>
              </TabPanels>
            </Tabs>
          </div>
        </template>
      </Card>

      <!-- Tree / TreeTable -->
      <Card>
        <template #title>Tree and TreeTable (lorebook grouping)</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Tree :value="treeNodes" :expandedKeys="treeExpanded" selectionMode="single" />
            <TreeTable :value="treeNodes" :expandedKeys="treeExpanded" dataKey="key">
              <Column field="label" header="Entry" expander />
              <Column field="key" header="Key" />
            </TreeTable>
          </div>
        </template>
      </Card>

      <!-- Inputs -->
      <Card>
        <template #title>Inputs and selectors</template>
        <template #content>
          <div class="u-col u-gap-3">
            <div class="ks-field">
              <label for="ks-text">InputText</label>
              <InputText id="ks-text" placeholder="Entry title" style="width: 100%" />
            </div>
            <div class="ks-field">
              <label for="ks-password">Password</label>
              <Password
                inputId="ks-password"
                :feedback="false"
                toggleMask
                placeholder="Write-only value"
                style="width: 100%"
              />
            </div>
            <div class="ks-field">
              <label for="ks-textarea">Textarea</label>
              <Textarea id="ks-textarea" rows="3" placeholder="Entry body" style="width: 100%" />
            </div>
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
              <div class="ks-field" style="flex: 1 1 12rem">
                <label for="ks-select">Select</label>
                <Select
                  v-model="selectValue"
                  inputId="ks-select"
                  :options="selectOptions"
                  optionLabel="label"
                  optionValue="value"
                  placeholder="Category"
                  style="width: 100%"
                />
              </div>
              <div class="ks-field" style="flex: 1 1 12rem">
                <label for="ks-multi">MultiSelect</label>
                <MultiSelect
                  v-model="multiValue"
                  inputId="ks-multi"
                  :options="multiOptions"
                  optionLabel="label"
                  optionValue="value"
                  display="chip"
                  placeholder="Surfaces"
                  :show-toggle-all="false"
                  style="width: 100%"
                />
              </div>
              <div class="ks-field" style="flex: 1 1 12rem">
                <label for="ks-auto">AutoComplete</label>
                <AutoComplete
                  v-model="autoValue"
                  inputId="ks-auto"
                  :suggestions="autoSuggestions"
                  placeholder="Search entries"
                  dropdown
                  style="width: 100%"
                />
              </div>
            </div>
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
              <div class="ks-field" style="flex: 1 1 12rem">
                <label for="ks-date">DatePicker</label>
                <DatePicker
                  v-model="dateValue"
                  inputId="ks-date"
                  dateFormat="yy-mm-dd"
                  placeholder="Filter date"
                  showIcon
                  style="width: 100%"
                />
              </div>
              <div class="u-flex u-gap-3" style="align-items: center">
                <div class="u-flex u-gap-2" style="align-items: center">
                  <Checkbox v-model="checkboxValue" binary inputId="ks-check" />
                  <label for="ks-check">Checkbox</label>
                </div>
                <div class="u-flex u-gap-2" style="align-items: center">
                  <ToggleSwitch v-model="toggleValue" inputId="ks-toggle" />
                  <label for="ks-toggle">ToggleSwitch</label>
                </div>
              </div>
            </div>
            <Divider />
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: center">
              <Paginator
                :totalRecords="24"
                :rows="5"
                :first="paginatorFirst"
                :alwaysShow="true"
                @page="onPaginatorPage"
              />
              <span class="u-muted" style="font-size: 0.875rem">Page first: {{ paginatorFirst }}</span>
            </div>
          </div>
        </template>
      </Card>

      <!-- File upload -->
      <Card>
        <template #title>FileUpload (basic bundle choose)</template>
        <template #content>
          <div class="u-col u-gap-2">
            <FileUpload
              mode="basic"
              chooseLabel="Choose bundle"
              accept=".json,.zst"
              :auto="false"
              :customUpload="true"
              @select="onFileSelect"
            />
            <span v-if="selectedFileNames.length > 0" class="u-muted">
              Selected: {{ selectedFileNames.join(', ') }}
            </span>
            <span v-else class="u-muted">No file selected.</span>
          </div>
        </template>
      </Card>

      <!-- Shell navigation menus -->
      <Card>
        <template #title>Menubar, PanelMenu, TieredMenu (shell/library nav)</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Menubar :model="navMenuItems" />
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-start">
              <PanelMenu :model="panelMenuItems" :multiple="true" style="min-width: 12rem" />
              <TieredMenu :model="tieredMenuItems" style="min-width: 10rem" />
            </div>
          </div>
        </template>
      </Card>

      <!-- Disclosures / collections / inputs -->
      <Card>
        <template #title>Accordion, Fieldset, ScrollPanel, Listbox, SelectButton, InputNumber, RadioButton, VirtualScroller</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Accordion v-model:value="accordionValue">
              <AccordionPanel value="general">
                <AccordionHeader>General</AccordionHeader>
                <AccordionContent>
                  <p style="margin: 0.5rem 0">Accordion panel content for the general section.</p>
                </AccordionContent>
              </AccordionPanel>
              <AccordionPanel value="party">
                <AccordionHeader>Party</AccordionHeader>
                <AccordionContent>
                  <p style="margin: 0.5rem 0">Accordion panel content for the party section.</p>
                </AccordionContent>
              </AccordionPanel>
            </Accordion>

            <Fieldset legend="Collapsible fieldset" :toggleable="true" v-model:collapsed="fieldsetCollapsed">
              <p style="margin: 0">Fieldset disclosure for grouped settings.</p>
            </Fieldset>

            <ScrollPanel style="width: 100%; height: 7rem">
              <div v-for="n in 12" :key="n" style="padding: 0.35rem 0.5rem">
                ScrollPanel row {{ n }}
              </div>
            </ScrollPanel>

            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-start">
              <Listbox
                v-model="listboxValue"
                :options="listboxOptions"
                option-label="label"
                option-value="value"
                aria-label="Sample entries"
                scroll-height="10rem"
                style="width: 14rem"
              />
              <div class="u-col u-gap-2">
                <SelectButton
                  v-model="selectButtonValue"
                  :options="selectButtonOptions"
                  option-label="label"
                  option-value="value"
                  :allow-empty="false"
                  aria-label="Editor mode"
                />
                <InputNumber v-model="numberValue" input-id="ks-number" :min="0" :max="999" show-buttons />
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <div class="u-flex u-gap-1" style="align-items: center">
                    <RadioButton v-model="radioValue" input-id="ks-radio-a" name="ks-radio" value="scene" />
                    <label for="ks-radio-a">Scene</label>
                  </div>
                  <div class="u-flex u-gap-1" style="align-items: center">
                    <RadioButton v-model="radioValue" input-id="ks-radio-b" name="ks-radio" value="focus" />
                    <label for="ks-radio-b">Focus</label>
                  </div>
                </div>
              </div>
            </div>

            <VirtualScroller :items="virtualRows" :item-size="40" scroll-height="160px" style="width: 100%">
              <template #item="{ item }">
                <div style="height: 40px; display: flex; align-items: center; padding: 0 0.5rem">
                  {{ item.label }}
                </div>
              </template>
            </VirtualScroller>
          </div>
        </template>
      </Card>

      <!-- Panel -->
      <Panel header="Panel" toggleable>
        <p style="margin: 0.25rem 0">Collapsible group for secondary content.</p>
      </Panel>
    </div>

    <!-- Dialog -->
    <Dialog
      v-model:visible="editVisible"
      modal
      header="Edit entry"
      :style="{ width: 'min(28rem, 92vw)' }"
    >
      <div class="u-col u-gap-3">
        <div class="u-col u-gap-1">
          <label for="ks-edit-title">Title</label>
          <InputText id="ks-edit-title" v-model="editTitle" style="width: 100%" />
        </div>
        <div class="u-col u-gap-1">
          <label for="ks-edit-body">Body</label>
          <Textarea id="ks-edit-body" v-model="editText" rows="4" style="width: 100%" />
        </div>
        <div class="u-flex u-gap-2" style="justify-content: flex-end">
          <Button label="Cancel" text severity="secondary" @click="editVisible = false" />
          <Button label="Save" @click="saveEdit">
            <template #icon><CheckIcon /></template>
          </Button>
        </div>
      </div>
    </Dialog>

    <!-- Drawer -->
    <Drawer v-model:visible="drawerVisible" position="right" header="Drawer">
      <div class="u-col u-gap-2">
        <p style="margin: 0">Narrow overlay panel content (rails use this below 900px).</p>
        <div>
          <Button label="Close" size="small" @click="drawerVisible = false" />
        </div>
      </div>
    </Drawer>

    <!-- Popover (OverlayPanel role) -->
    <Popover ref="popover">
      <div class="u-col u-gap-1" style="max-width: 16rem">
        <strong>Popover</strong>
        <span class="u-muted" style="font-size: 0.875rem">
          Used for budget/context popovers and overflow details.
        </span>
      </div>
    </Popover>
  </div>
</template>

<style scoped>
.context-demo {
  padding: 1rem;
  border: 1px dashed var(--p-content-border-color, rgba(127, 127, 127, 0.35));
  border-radius: 6px;
  user-select: none;
}
.ks-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 0;
}
</style>
