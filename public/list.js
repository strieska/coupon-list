const listId = window.location.pathname.split('/')[2] || '';
const listStatus = document.getElementById('list-status');
const listTitle = document.getElementById('list-title');
const couponList = document.getElementById('coupon-list');
const errorBox = document.getElementById('error-box');
const undoNotice = document.getElementById('undo-notice');
const undoMessage = document.getElementById('undo-message');
const undoCountdown = document.getElementById('undo-countdown');
const undoButton = document.getElementById('undo-button');
const actionFeedback = document.getElementById('action-feedback');
let expandedCouponId = null;
let undoId = null;
let undoTimer = null;
let actionPending = false;
let listVersion = 0;

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
}

function hideError() {
  errorBox.textContent = '';
  errorBox.classList.add('hidden');
}

function setActionPending(pending) {
  actionPending = pending;
  undoButton.disabled = pending;
  couponList.querySelectorAll('[data-action]').forEach((button) => {
    button.disabled = pending;
  });
}

function renderUndo(undo) {
  clearInterval(undoTimer);
  undoId = undo?.id || null;
  undoNotice.classList.toggle('hidden', !undoId);
  if (!undoId) {
    return;
  }

  const deadline = Date.now() + undo.remainingMs;
  undoMessage.textContent = undo.action === 'skip' ? 'Coupon skipped.' : 'Coupon redeemed.';
  function updateCountdown() {
    const remaining = Math.ceil((deadline - Date.now()) / 1000);
    undoCountdown.textContent = `${Math.max(0, remaining)} seconds to undo`;
    if (remaining <= 0) {
      clearInterval(undoTimer);
      undoId = null;
      undoNotice.classList.add('hidden');
    }
  }
  undoTimer = setInterval(updateCountdown, 100);
  updateCountdown();
}

undoButton.addEventListener('click', async () => {
  if (!undoId || actionPending) {
    return;
  }
  setActionPending(true);
  hideError();
  try {
    const response = await fetch(`/api/lists/${listId}/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ undoId })
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || 'Unable to undo the action.');
    }
    expandedCouponId = null;
    renderList(payload);
    actionFeedback.textContent = 'Action undone.';
  } catch (error) {
    showError(error.message);
  } finally {
    setActionPending(false);
  }
});

function renderCard(coupon, listMode) {
  const title = coupon.title || 'Hidden coupon';
  const statusText = coupon.status === 'redeemed'
    ? 'Redeemed'
    : coupon.status === 'skipped'
      ? 'Skipped'
      : coupon.status === 'active'
        ? 'Active'
        : coupon.status === 'locked'
          ? 'Locked'
          : 'Available';

  if (coupon.status === 'locked') {
    return `
      <article class="coupon-card locked" data-id="${coupon.id}">
        <div class="card-header">
          <span class="card-number">#${coupon.id.split('-').pop()}</span>
          <span class="badge">Locked</span>
        </div>
        <div class="locked-label"><span class="locked-dot"></span> Locked</div>
      </article>
    `;
  }

  const descriptionVisible = String(expandedCouponId) === String(coupon.id) || coupon.status === 'active';
  const actions = coupon.status === 'active' && listMode === 'sequential'
    ? `
      <div class="card-actions">
        <button class="action-button redeem" type="button" data-action="redeem" data-id="${coupon.id}">Redeem</button>
        <button class="action-button skip" type="button" data-action="skip" data-id="${coupon.id}">Skip</button>
      </div>
    `
    : coupon.status === 'available' && listMode === 'open'
      ? `
        <div class="card-actions">
          <button class="action-button redeem" type="button" data-action="redeem" data-id="${coupon.id}">Redeem</button>
        </div>
      `
      : '';

  return `
    <article class="coupon-card ${coupon.status} ${descriptionVisible ? 'expanded' : 'collapsed'}" data-id="${coupon.id}">
      <div class="card-header">
        <span class="card-number">#${coupon.id.split('-').pop()}</span>
        <span class="badge">${statusText}</span>
      </div>
      <h2 class="card-title">${title}</h2>
      ${descriptionVisible ? `<p class="card-description">${coupon.description || 'No description available.'}</p>` : ''}
      ${descriptionVisible ? actions : ''}
    </article>
  `;
}

async function fetchList() {
  const response = await fetch(`/api/lists/${listId}`);
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || 'Unable to load the list.');
  }
  return response.json();
}

async function redeemCoupon(couponId, action) {
  const response = await fetch(`/api/lists/${listId}/coupons/${couponId}/${action}`, {
    method: 'POST'
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || 'Unable to update the list.');
  }

  renderList(payload);
}

function renderList(list) {
  listVersion += 1;
  hideError();
  actionFeedback.textContent = '';
  renderUndo(list.undo);
  document.body.classList.toggle('christmas-theme', list.christmasDesign === true);
  listTitle.textContent = list.title || 'Coupon chain';

  if (!list?.coupons?.length) {
    couponList.innerHTML = '<div class="empty-state">This list is empty.</div>';
    return;
  }

  const activeCoupon = list.coupons.find((coupon) => coupon.status === 'active');
  if (activeCoupon && expandedCouponId === null) {
    expandedCouponId = activeCoupon.id;
  }

  couponList.innerHTML = list.coupons.map((coupon) => renderCard(coupon, list.mode)).join('');

  couponList.querySelectorAll('.coupon-card:not(.locked)').forEach((card) => {
    card.addEventListener('click', (event) => {
      const actionButton = event.target.closest('[data-action]');
      if (actionButton) {
        return;
      }

      const couponId = card.dataset.id;
      if (expandedCouponId === couponId) {
        expandedCouponId = null;
      } else {
        expandedCouponId = couponId;
      }
      const version = listVersion;
      fetchList().then((list) => {
        if (!actionPending && version === listVersion) {
          renderList(list);
        }
      }).catch((error) => showError(error.message));
    });
  });

  couponList.querySelectorAll('[data-action]').forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (actionPending) {
        return;
      }
      setActionPending(true);
      const { action, id } = button.dataset;
      try {
        await redeemCoupon(id, action);
      } catch (error) {
        showError(error.message);
      } finally {
        setActionPending(false);
      }
    });
  });

  const finishedCount = list.coupons.filter((coupon) => coupon.status === 'redeemed' || coupon.status === 'skipped').length;
  listStatus.textContent = `🎁 ${finishedCount} of ${list.coupons.length} gifts claimed or passed on`;
  setActionPending(actionPending);
}

(async function init() {
  try {
    const list = await fetchList();
    renderList(list);
  } catch (error) {
    showError(error.message);
  }
})();
