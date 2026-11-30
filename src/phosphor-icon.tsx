import type { SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "children" | "dangerouslySetInnerHTML"> & {
  size?: string | number;
};

export function phosphorIcon(svg: string) {
  // Only pass SVGs imported from the Phosphor package.
  const markup = { __html: svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>")) };
  return ({ size, ...props }: IconProps) => (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 256 256"
      fill="currentColor"
      width={size}
      height={size}
      {...props}
      dangerouslySetInnerHTML={markup}
    />
  );
}
