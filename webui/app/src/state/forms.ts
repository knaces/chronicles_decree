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
