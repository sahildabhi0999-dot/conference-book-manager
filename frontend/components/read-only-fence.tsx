"use client";

/**
 * Disables every form control inside it for read-only university roles (editor, viewer).
 * Rendered as a `display: contents` fieldset so it does not change the surrounding layout.
 * The backend still enforces ownership on every write; this only prevents doomed requests.
 */
export function ReadOnlyFence({
  disabled,
  children,
}: {
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <fieldset className="readonly-fence" disabled={disabled}>
      {children}
    </fieldset>
  );
}
