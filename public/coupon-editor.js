class CouponEditor {
  constructor(container, showError, hideError) {
    this.container = container;
    this.showError = showError;
    this.nextId = 0;
    container.innerHTML = `
      <h2>Coupons</h2>
      <div class="coupon-editor-items"></div>
      <button class="secondary-button add-coupon" type="button">Add coupon</button>
      <details class="bulk-import">
        <summary>Bulk import</summary>
        <p class="meta-text">Paste a JSON array or one coupon per line: Title | Description. Import replaces the current coupon fields.</p>
        <label for="coupon-file">Upload a JSON or text file</label>
        <input id="coupon-file" type="file" accept=".json,.txt,application/json,text/plain" />
        <label for="coupon-import">Or paste coupons</label>
        <textarea id="coupon-import" placeholder="Free coffee | A warm drink"></textarea>
        <button class="secondary-button import-coupons" type="button">Import coupons</button>
      </details>
      <p class="meta-text editor-status" role="status"></p>
    `;
    this.items = container.querySelector('.coupon-editor-items');
    this.status = container.querySelector('.editor-status');
    container.querySelector('.add-coupon').addEventListener('click', () => {
      this.addCoupon();
      this.update();
      this.items.lastElementChild.querySelector('input').focus();
    });
    container.querySelector('.import-coupons').addEventListener('click', () => {
      hideError();
      try {
        this.setCoupons(CouponEditor.parseImport(container.querySelector('#coupon-import').value));
        this.status.textContent = 'Coupons imported.';
      } catch (error) {
        this.showError(error.message);
      }
    });
    container.querySelector('#coupon-file').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      hideError();
      try {
        container.querySelector('#coupon-import').value = await file.text();
        this.status.textContent = 'File loaded. Select Import coupons to replace the editor contents.';
      } catch (error) {
        this.showError(`Unable to read the file. ${error.message}`);
      }
    });
    this.setCoupons([{ title: '', description: '' }]);
  }

  static parseImport(text) {
    const trimmed = text.trim();
    if (!trimmed) throw new Error('Provide at least one coupon to import.');
    let coupons;
    if (/^[\[{]/.test(trimmed)) {
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        throw new Error('Invalid JSON. Provide an array of coupons with title and description fields.');
      }
      coupons = Array.isArray(parsed) ? parsed : parsed?.coupons;
    } else {
      coupons = trimmed.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
        const [title, ...description] = line.split('|');
        return { title: title.trim(), description: description.join('|').trim() };
      });
    }
    if (!Array.isArray(coupons) || !coupons.length || coupons.some((coupon) =>
      !coupon || typeof coupon !== 'object' ||
      (coupon.title !== undefined && typeof coupon.title !== 'string') ||
      (coupon.description !== undefined && typeof coupon.description !== 'string') ||
      !(coupon.title?.trim() || coupon.description?.trim())
    )) {
      throw new Error('Each imported coupon must have a title or description.');
    }
    return coupons;
  }

  addCoupon(coupon = {}) {
    const id = this.nextId++;
    const item = document.createElement('fieldset');
    item.className = 'coupon-editor-item';
    item.innerHTML = `
      <legend></legend>
      <label for="coupon-title-${id}">Title</label>
      <input id="coupon-title-${id}" class="coupon-title-input" type="text" />
      <label for="coupon-description-${id}">Description</label>
      <textarea id="coupon-description-${id}" class="coupon-description-input"></textarea>
      <div class="editor-actions">
        <button class="secondary-button move-up" type="button">Move up</button>
        <button class="secondary-button move-down" type="button">Move down</button>
        <button class="secondary-button remove-coupon" type="button">Remove</button>
      </div>
    `;
    item.querySelector('input').value = coupon.title || '';
    item.querySelector('textarea').value = coupon.description || '';
    item.querySelector('.move-up').addEventListener('click', () => {
      const previous = item.previousElementSibling;
      if (previous) this.items.insertBefore(item, previous);
      this.update();
      item.querySelector('.move-down').focus();
    });
    item.querySelector('.move-down').addEventListener('click', () => {
      const next = item.nextElementSibling;
      if (next) this.items.insertBefore(next, item);
      this.update();
      item.querySelector('.move-up').focus();
    });
    item.querySelector('.remove-coupon').addEventListener('click', () => {
      const neighbor = item.nextElementSibling || item.previousElementSibling;
      item.remove();
      this.update();
      (neighbor?.querySelector('input') || this.container.querySelector('.add-coupon')).focus();
    });
    this.items.appendChild(item);
  }

  update() {
    Array.from(this.items.children).forEach((item, index, items) => {
      item.querySelector('legend').textContent = `Coupon ${index + 1}`;
      item.querySelector('.move-up').disabled = index === 0;
      item.querySelector('.move-down').disabled = index === items.length - 1;
    });
    const count = this.items.children.length;
    this.status.textContent = `${count} ${count === 1 ? 'coupon' : 'coupons'}`;
  }

  setCoupons(coupons) {
    this.items.replaceChildren();
    coupons.forEach((coupon) => this.addCoupon(coupon));
    this.update();
  }

  getCoupons() {
    const coupons = Array.from(this.items.children, (item) => ({
      title: item.querySelector('input').value.trim(),
      description: item.querySelector('textarea').value.trim()
    }));
    if (!coupons.length || coupons.some((coupon) => !coupon.title && !coupon.description)) {
      throw new Error('Give each coupon a title or description, or remove empty coupons.');
    }
    return coupons;
  }
}
