"use client";

import "./globals.css";
import { useEffect } from "react";
import { Button } from "@beirut-time/ui/foundation";

/**
 * The reload button is the shared Button. When the app stylesheet did load, its
 * button rules win; these values sit in the lowest layer only so the button still
 * reads as a button when the stylesheet is missing.
 */
const RELOAD_FALLBACK =
  "@layer base{.bt-global-reload{font:inherit;font-weight:var(--bt-weight-strong,600);padding:0.5rem 1rem;border-radius:var(--bt-radius-raised,0.75rem);border:0;background:var(--primary,CanvasText);color:var(--primary-foreground,Canvas);cursor:pointer}}";

/**
 * Last-resort boundary for an error in the ROOT layout itself. It replaces
 * the document, so it carries its own minimal markup and fallback styles (the
 * global stylesheet may not be there). Everything below the root layout is
 * caught by app/(app)/error.tsx and the department boundaries instead.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          fontFamily: "ui-sans-serif, system-ui, sans-serif",
          background: "var(--background)",
          color: "var(--foreground)",
        }}
      >
        <main style={{ textAlign: "center", padding: "2rem", maxWidth: "26rem" }}>
          <div role="alert">
            <h1 style={{ fontSize: "1.125rem", margin: "0 0 0.5rem" }}>
              Beirut Time hit a problem
            </h1>
            <p style={{ fontSize: "0.875rem", opacity: 0.75, margin: "0 0 1.25rem" }}>
              The app could not start this page. Reloading usually clears it. لم يتم تحميل الصفحة.
              {error.digest ? ` Reference: ${error.digest}` : ""}
            </p>
          </div>
          <style>{RELOAD_FALLBACK}</style>
          <Button className="bt-global-reload" onClick={reset}>
            Reload · حاول مجدداً
          </Button>
        </main>
      </body>
    </html>
  );
}
