/**
 * على الشاشات الضيقة قد يلتفّ الاسم الطويل على سطرين: ما بين القوسين يبقى
 * كتلة واحدة، فيكون الالتفاف قبل «(» لا وسط «نصف اتومتيك». النص نفسه لا يتغيّر.
 */
export function NavLabel({ label }: { label: string }) {
  const at = label.indexOf(" (");
  if (at < 0) return <>{label}</>;
  return (
    <span>
      {label.slice(0, at)} <span className="whitespace-nowrap">{label.slice(at + 1)}</span>
    </span>
  );
}
