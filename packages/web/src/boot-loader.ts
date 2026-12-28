// Boot loader — minimal first-paint spinner shown before the app hydrates.
// Pure inline HTML/CSS/JS so it paints on first frame (no module deps).

export function getBootLoaderStyles(): string {
  return `
/* ── Boot Loader ──────────────────────────────────── */
#cr-boot-loader {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  opacity: 1;
  background: var(--cr-page-wash);
  transition: opacity 0.12s ease-out;
}

#cr-boot-loader.boot-exit {
  opacity: 0;
  pointer-events: none;
}

.boot-spinner {
  width: 36px;
  height: 36px;
  border-radius: 999px;
  border: 3px solid var(--border);
  border-top-color: var(--primary);
  animation: boot-spin 0.7s linear infinite;
}

@keyframes boot-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Respect reduced motion while keeping the loader visible. */
@media (prefers-reduced-motion: reduce) {
  .boot-spinner {
    animation-duration: 1.4s;
  }
  #cr-boot-loader {
    transition-duration: 0.01ms;
  }
}
`;
}

export function getBootLoaderHtml(): string {
  return `
<div id="cr-boot-loader" aria-label="Loading application" role="status">
  <div class="boot-spinner" aria-hidden="true"></div>
</div>`;
}

export function getBootLoaderScript(): string {
  return `<script>
(() => {
  const loaderEl = document.getElementById("cr-boot-loader");
  if (!loaderEl) return;

  window.__crBootDismiss = () => {
    loaderEl.classList.add("boot-exit");
    loaderEl.addEventListener("transitionend", () => loaderEl.remove(), { once: true });
    setTimeout(() => loaderEl.remove(), 400);
  };
})();
</script>`;
}
