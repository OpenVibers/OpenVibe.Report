'use strict';
(() => {
    const form = document.querySelector('[data-ar-filters]');
    if (!form) return;
    const button = form.querySelector('button[type=submit]');
    if (button) button.hidden = true;
    let pending;
    form.addEventListener('change', event => {
        if (!event.target.matches('select,input[type=radio]')) return;
        clearTimeout(pending);
        form.requestSubmit();
    });
    form.addEventListener('input', event => {
        if (event.target.name !== 'q') return;
        clearTimeout(pending);
        pending = setTimeout(() => form.requestSubmit(), 400);
    });
    form.addEventListener('submit', () => clearTimeout(pending));
})();
