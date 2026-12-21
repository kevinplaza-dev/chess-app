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
 */
export function FilePicker({ id, label, fileName, inputRef, ...input }: Props) {
  return <div className="file-picker">
    <span className="file-picker-control">
      <input {...input} id={id} ref={inputRef} type="file" className="file-picker-input" />
      <label htmlFor={id} className="button-quiet">{label}</label>
    </span>
    {fileName && <span className="file-picker-name">{fileName}</span>}
  </div>;
}
