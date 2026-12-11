/** Keep the complete duration readable while allowing gallery numerals to stand out. */
export function TimeValue({
  label,
}: {
  /** Already localized duration or state. */ label: string;
}) {
  return (
    <span className="time-value" data-numeric={/\d/.test(label) || undefined}>
      {label.split(/(\d+(?:[.,]\d+)?)/).map((part, index) => (
        <span
          className={/^\d/.test(part) ? 'time-number' : 'time-text'}
          key={index}
        >
          {part}
        </span>
      ))}
    </span>
  );
}
