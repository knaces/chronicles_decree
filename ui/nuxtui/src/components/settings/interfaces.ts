// Words for the installed interfaces, shared by the account's choice and the
// Server page.
import type { UIInfo } from '@/contracts/wire.generated';

export function interfaceLabel(ui: Pick<UIInfo, 'id' | 'shipped'>): string {
  return ui.shipped ? `${ui.id} (comes with the app)` : ui.id;
}

export function interfaceItems(uis: readonly UIInfo[]): { label: string; value: string }[] {
  return uis.map((ui) => ({ label: interfaceLabel(ui), value: ui.id }));
}

export function interfaceProblem(ui: Pick<UIInfo, 'id' | 'problem'>): string {
  if (ui.problem === 'address') {
    return `It was built in a folder with another name. Name the folder in "ui" also "${ui.id}", build it again and copy the new files.`;
  }
  if (ui.problem === 'name') {
    return `The server uses the address /${ui.id} itself. Give the folder another name and build it again.`;
  }
  return '';
}
