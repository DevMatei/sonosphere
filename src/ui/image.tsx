import { useState, type ComponentProps, type ReactNode } from "react";

type ImageProps = Pick<ComponentProps<"img">, "width" | "height" | "srcSet" | "sizes"> & {
  src?: string | null;
  alt: string;
  className?: string;
  fallback?: ReactNode;
  errorFallback?: ReactNode;
  loading?: "lazy" | "eager";
  onLoad?: (img: HTMLImageElement) => void;
};

export function ImageWithFallback(props: ImageProps) {
  // A new URL gets fresh state and cannot inherit errors from the previous image.
  return <ImageState key={props.src} {...props} />;
}

function ImageState({
  src,
  alt,
  className = "",
  fallback = null,
  errorFallback = fallback,
  loading = "lazy",
  width,
  height,
  srcSet,
  sizes,
  onLoad,
}: ImageProps) {
  const [state, setState] = useState<"loading" | "loaded" | "error">(src ? "loading" : "error");
  return (
    <span className={`image-frame ${className}`} data-state={state}>
      {state !== "loaded" && (state === "error" ? errorFallback : fallback)}
      {src && state !== "error" && (
        <img
          sizes={sizes}
          srcSet={srcSet}
          src={src}
          alt={alt}
          width={width}
          height={height}
          loading={loading}
          decoding="async"
          aria-hidden={state !== "loaded"}
          onLoad={(e) => {
            const ok = e.currentTarget.naturalWidth > 0;
            setState(ok ? "loaded" : "error");
            if (ok) onLoad?.(e.currentTarget);
          }}
          onError={() => setState("error")}
        />
      )}
    </span>
  );
}
