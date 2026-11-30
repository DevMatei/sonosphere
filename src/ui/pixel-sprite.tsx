import type { PixelCollection } from "../../shared/pixel-cosmetics";

export function spritePixels(rows: readonly string[], paint: (x: number, y: number, shade: number) => void) {
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== ".") paint(x, y, Number(row[x]) - 1);
    }
  });
}

export function PixelSprite({
  art,
  part,
  nested = false,
}: {
  art: PixelCollection;
  part: keyof Omit<PixelCollection, "colors">;
  nested?: boolean;
}) {
  const rows = art[part];
  const paths = ["", "", ""];
  spritePixels(rows, (x, y, shade) => {
    paths[shade] += `M${x} ${y}h1v1h-1z`;
  });
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={nested ? 1 : "100%"}
      height={nested ? 1 : "100%"}
      viewBox={`0 0 ${rows[0].length} ${rows.length}`}
      preserveAspectRatio={nested ? "none" : undefined}
      shapeRendering="crispEdges"
    >
      {paths.map((path, index) => path && <path key={index} fill={art.colors[index]} d={path} />)}
    </svg>
  );
}
