// Read one named form control's string value ("" when the control is absent).
// Shared by the settings editors, which all build save payloads from a form.
export function formValue(form: HTMLFormElement, name: string): string {
  const control = form.elements.namedItem(name) as
    | HTMLInputElement
    | HTMLSelectElement
    | HTMLTextAreaElement
    | null;
  return control?.value ?? "";
}

// Read a named list control: a `ui-multiselect` when present, otherwise the
// legacy comma-separated input value.
export function formList(form: HTMLFormElement, name: string): string[] {
  const multi = form.querySelector(`ui-multiselect[name="${name}"]`) as
    | (HTMLElement & { values?: string[]; currentValues?: string[] })
    | null;
  if (multi) return [...(multi.currentValues ?? multi.values ?? [])];
  return formValue(form, name)
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}
