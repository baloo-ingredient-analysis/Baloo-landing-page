// Credit for products whose label data came from Open Food Facts. Their database is ODbL and their
// photos CC BY-SA: both require naming the source next to the data, with a link to the licence.
export function DataSource({ barcode }: { barcode: string | null }) {
  const link = "underline decoration-line underline-offset-2 hover:text-ink";
  const product = barcode
    ? `https://world.openfoodfacts.org/product/${encodeURIComponent(barcode)}`
    : "https://world.openfoodfacts.org";
  return (
    <p className="mt-8 text-xs leading-relaxed text-muted">
      Product data from{" "}
      <a href={product} target="_blank" rel="noopener noreferrer" className={link}>
        Open Food Facts
      </a>
      , under the{" "}
      <a
        href="https://opendatacommons.org/licenses/odbl/1-0/"
        target="_blank"
        rel="noopener noreferrer"
        className={link}
      >
        Open Database License
      </a>
      . Explanations by Baloo.
    </p>
  );
}
