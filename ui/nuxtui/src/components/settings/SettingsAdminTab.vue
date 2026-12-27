<script setup lang="ts">
// Settings > Admin: hosts the landed admin sections (System, Other devices, Companion,
// Compression server, Backup, Users, Audit) behind an in-page vendor UTabs.
// Section tabs are local component state (not routes); the settings
// top-level tabs (/settings/:tab) are route tabs owned by SettingsView +
// ContainerTabs. Vendor UTabs owns the tab semantics (trigger aria-controls
// -> tabpanel, panel aria-labelledby -> trigger, tabindex=0, roving tabindex
// + arrow/Home/End keys); `#content` + `unmount-on-hide` lazily mount only
// the active section so each section owns its store loads and unmounts when
// hidden. Unknown emitted section ids are ignored (active section stays
// put). One outer scroll region; sections that do not pad themselves receive
// padding here. Admin access is already gated by SettingsView/router.
import { ref } from 'vue';
import type { Component } from 'vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import { WRAPPING_TABS } from '@/components/container/wrapping-tabs';
import AdminAuditSection from './admin/AdminAuditSection.vue';
import AdminBackupSection from './admin/AdminBackupSection.vue';
import AdminCompanionSection from './admin/AdminCompanionSection.vue';
import AdminCompressionServerSection from './admin/AdminCompressionServerSection.vue';
import AdminDevicesSection from './admin/AdminDevicesSection.vue';
import AdminSystemSection from './admin/AdminSystemSection.vue';
import AdminUsersSection from './admin/AdminUsersSection.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';

type AdminSectionId =
  | 'system'
  | 'devices'
  | 'companion'
  | 'compression-server'
  | 'backup'
  | 'users'
  | 'audit';

const ADMIN_SECTION_TABS: ReadonlyArray<{ id: AdminSectionId; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'devices', label: 'Other devices' },
  { id: 'companion', label: 'Companion' },
  { id: 'compression-server', label: 'Compression server' },
  { id: 'backup', label: 'Backup' },
  { id: 'users', label: 'Users' },
  { id: 'audit', label: 'Audit' },
];

const SECTION_COMPONENTS: Record<AdminSectionId, Component> = {
  system: AdminSystemSection,
  devices: AdminDevicesSection,
  companion: AdminCompanionSection,
  'compression-server': AdminCompressionServerSection,
  backup: AdminBackupSection,
  users: AdminUsersSection,
  audit: AdminAuditSection,
};

// Config form sections own their scroll body and sibling footer. Companion
// renders its own inset; Backup/Users/Audit use the host's padded scroll body.
const PADDED_SECTIONS = new Set<AdminSectionId>(['devices', 'backup', 'users', 'audit']);

const DEFAULT_SECTION: AdminSectionId = 'system';
const section = ref<AdminSectionId>(DEFAULT_SECTION);
const tabItems = ADMIN_SECTION_TABS.map((tab) => ({ label: tab.label, value: tab.id }));

function isAdminSectionId(value: string): value is AdminSectionId {
  return ADMIN_SECTION_TABS.some((tab) => tab.id === value);
}

function sectionId(value: unknown): AdminSectionId {
  const id = String(value);
  return isAdminSectionId(id) ? id : DEFAULT_SECTION;
}

function sectionComponent(value: unknown): Component {
  return SECTION_COMPONENTS[sectionId(value)];
}

function sectionPadded(value: unknown): boolean {
  return PADDED_SECTIONS.has(sectionId(value));
}

function onSectionChange(value: string | number): void {
  const id = String(value);
  if (!isAdminSectionId(id) || id === section.value) return;
  section.value = id;
}
</script>

<template>
  <div
    data-settings-admin
    class="flex h-full min-h-0 min-w-0 flex-1 flex-col"
  >
    <UTabs
      data-admin-section-tabs
      :items="tabItems"
      :model-value="section"
      unmount-on-hide
      variant="link"
      color="primary"
      size="sm"
      class="min-h-0 min-w-0 flex-1 flex-col items-stretch gap-0"
      :ui="{
        list: `relative flex w-full max-w-full shrink-0 items-center border-b border-default px-3 py-1 ${WRAPPING_TABS.list}`,
        indicator: WRAPPING_TABS.indicator,
        trigger: WRAPPING_TABS.trigger,
        content: 'flex min-h-0 min-w-0 flex-1 flex-col',
      }"
      @update:model-value="onSectionChange"
    >
      <template #default="{ item }">
        <span
          :data-admin-section-tab="item.value"
          :data-active="section === item.value ? 'true' : 'false'"
        >{{ item.label }}</span>
      </template>
      <template #content="{ item }">
        <component
          v-if="sectionId(item.value) === 'system' || sectionId(item.value) === 'compression-server'"
          :is="sectionComponent(item.value)"
          :data-admin-active-section="sectionId(item.value)"
        />
        <SettingsTabPanel
          v-else
          :data-admin-active-section="sectionId(item.value)"
          :padded="sectionPadded(item.value)"
        >
          <component :is="sectionComponent(item.value)" />
        </SettingsTabPanel>
      </template>
    </UTabs>
  </div>
</template>
