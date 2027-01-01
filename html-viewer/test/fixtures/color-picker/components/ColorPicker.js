// A small fictional component for the media tests. The literal below names a file the test Host refuses.
const fallbackMark = 'assets/shared/refused-mark.png';
customElements.define('color-picker', class extends HTMLElement {
  connectedCallback() {
    this.dataset.fallback = fallbackMark;
    this.textContent = 'Blue';
  }
});
