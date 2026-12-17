// Thin helper over OpenVue useConfirm for named destructive/confirm actions.
// Call inside component setup (requires the ConfirmationService plugin and a
// mounted <ConfirmDialog />, both provided by App.vue).
import { useConfirm } from 'openvue';

export interface ConfirmActionOptions {
  header: string;
  message: string;
  acceptLabel?: string;
  rejectLabel?: string;
  /** Style the accept button as danger. */
  destructive?: boolean;
  accept: () => void | Promise<void>;
  reject?: () => void;
}

export function useConfirmAction(): (options: ConfirmActionOptions) => void {
  const confirm = useConfirm();
  return function confirmAction(options: ConfirmActionOptions): void {
    confirm.require({
      header: options.header,
      message: options.message,
      acceptLabel: options.acceptLabel ?? 'Confirm',
      rejectLabel: options.rejectLabel ?? 'Cancel',
      ...(options.destructive ? { acceptProps: { severity: 'danger' } } : {}),
      accept: () => {
        void options.accept();
      },
      reject: options.reject,
    });
  };
}
