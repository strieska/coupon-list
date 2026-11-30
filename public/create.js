const form = document.getElementById('create-form');
const resultBox = document.getElementById('result');
const errorBox = document.getElementById('error-box');
const redeemLinkEl = document.getElementById('redeem-link');
const manageLinkEl = document.getElementById('manage-link');
const qrCodeEl = document.getElementById('qr-code');
const fileInput = document.getElementById('coupon-file');
const couponsInput = document.getElementById('coupons');
const sharingStatus = document.getElementById('sharing-status');
const downloadButton = document.getElementById('download-gift-card');
let createdList = null;

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove('hidden');
}

function hideError() {
  errorBox.textContent = '';
  errorBox.classList.add('hidden');
}

async function copyLink(link, label) {
  hideError();
  sharingStatus.textContent = '';
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error('Clipboard unavailable.');
    }
    await navigator.clipboard.writeText(link.href);
    sharingStatus.textContent = `${label} copied.`;
  } catch (error) {
    showError('Could not copy the link. Press and hold or right-click the link above to copy it manually.');
  }
}

document.getElementById('copy-redeem-link').addEventListener('click', () => copyLink(redeemLinkEl, 'Redeem link'));
document.getElementById('copy-manage-link').addEventListener('click', () => copyLink(manageLinkEl, 'Private management link'));

function drawWrappedText(context, text, y, maxWidth, lineHeight) {
  let line = '';
  for (const character of text) {
    if (line && context.measureText(line + character).width > maxWidth) {
      context.fillText(line, 500, y);
      line = '';
      y += lineHeight;
    }
    line += character;
  }
  context.fillText(line, 500, y);
}

downloadButton.addEventListener('click', async () => {
  hideError();
  sharingStatus.textContent = '';
  downloadButton.disabled = true;
  try {
    if (!createdList) {
      throw new Error('Create a list before downloading a gift card.');
    }
    await qrCodeEl.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 1200;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Your browser does not support gift card images.');
    }

    const christmas = createdList.christmasDesign === true;
    const background = context.createLinearGradient(0, 0, 1000, 1200);
    background.addColorStop(0, christmas ? '#8e2635' : '#0e3357');
    background.addColorStop(1, christmas ? '#173c2c' : '#0d7a75');
    context.fillStyle = background;
    context.fillRect(0, 0, 1000, 1200);
    context.strokeStyle = christmas ? '#e8c675' : '#8ef7d5';
    context.lineWidth = 4;
    context.strokeRect(32, 32, 936, 1136);
    context.fillStyle = christmas ? '#fff8e9' : '#edf9ff';
    context.textAlign = 'center';
    context.font = 'bold 24px sans-serif';
    context.fillText('A GIFT FOR YOU', 500, 100);
    context.font = 'bold 40px sans-serif';
    drawWrappedText(context, createdList.title, 180, 840, 52);

    context.fillStyle = '#ffffff';
    context.fillRect(276, 376, 448, 448);
    context.imageSmoothingEnabled = false;
    context.drawImage(qrCodeEl, 300, 400, 400, 400);
    context.fillStyle = christmas ? '#fff8e9' : '#edf9ff';
    context.font = '32px sans-serif';
    context.fillText('Scan to open your coupons', 500, 930);
    context.font = '24px sans-serif';
    context.fillText('Something special, just for you.', 500, 990);

    const link = document.createElement('a');
    link.download = 'coupon-gift-card.png';
    link.href = canvas.toDataURL('image/png');
    document.body.appendChild(link);
    link.click();
    link.remove();
    sharingStatus.textContent = 'Gift card download started.';
  } catch (error) {
    showError(`Could not download the gift card. ${error.message}`);
  } finally {
    downloadButton.disabled = false;
  }
});

fileInput.addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  const text = await file.text();
  couponsInput.value = text;
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  hideError();
  resultBox.classList.add('hidden');
  sharingStatus.textContent = '';
  createdList = null;

  const formData = new FormData(form);
  const body = {
    title: formData.get('title'),
    mode: formData.get('mode'),
    christmasDesign: formData.has('christmasDesign'),
    coupons: formData.get('coupons')
  };

  try {
    const response = await fetch('/api/lists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || 'Could not create the list.');
    }

    redeemLinkEl.href = payload.redeemLink;
    redeemLinkEl.textContent = payload.redeemLink;
    manageLinkEl.href = payload.managementLink;
    manageLinkEl.textContent = payload.managementLink;
    qrCodeEl.src = payload.qrCode;
    createdList = payload;
    resultBox.classList.remove('hidden');
  } catch (error) {
    showError(error.message);
  }
});
