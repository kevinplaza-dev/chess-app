import type { InputHTMLAttributes, Ref } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className" | "id"> & {
  id: string;
  /** The button's text, which is also the input's accessible name. */
  label: string;
  /** The chosen file's name, shown beside the button. */
  fileName?: string | null;
  inputRef?: Ref<HTMLInputElement>;
};

/**
 * A file input drawn as a quiet button. The real input lies over the button (transparent), so a click,
 * a drop, Tab, Space and Enter all reach it, and screen readers hear a file button named by the label.
 * The label is aria-hidden and names the input through aria-labelledby, so browse mode reads it once (as the
 * button), not as loose text and then again as the button; htmlFor keeps a click on it opening the picker.
 */
export function FilePicker({ id, label, fileName, inputRef, ...input }: Props) {
  return <div className="file-picker">
    <span className="file-picker-control">
      <input {...input} id={id} ref={inputRef} type="file" className="file-picker-input" aria-labelledby={`${id}-label`} />
      <label htmlFor={id} id={`${id}-label`} className="button-quiet" aria-hidden="true">{label}</label>
    </span>
    {fileName && <span className="file-picker-name">{fileName}</span>}
  </div>;
}
