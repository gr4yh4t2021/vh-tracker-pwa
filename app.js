const CLIENT_ID = "242447119913-95a13bkspa607s0i9qm336makj8ghgbk.apps.googleusercontent.com";
const FILE_ID = "16JAwwRFNF20fJ8OEclwjDpus9ld6X3Cy";
const SCOPES = "https://www.googleapis.com/auth/drive.file";

let accessToken = null;
let tokenClient = null;
let db = null;
let currentVehicleId = null;

const statusEl = document.getElementById("status");
const setStatus = (msg) => { statusEl.textContent = msg; };

window.addEventListener("load", () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  }
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID,
    scope: SCOPES,
    callback: async (resp) => {
      if (resp.error) {
        setStatus("Auth error: " + resp.error);
        return;
      }
      accessToken = resp.access_token;
      document.getElementById("btnReload").disabled = false;
      await loadFromDrive();
    }
  });
});

document.getElementById("btnSignin").onclick = () => {
  tokenClient.requestAccessToken({ prompt: "" });
};

document.getElementById("btnReload").onclick = () => loadFromDrive();

async function loadFromDrive() {
  setStatus("Loading vehicle_maintenance.json from Google Drive...");
  const res = await fetch(`https://www.googleapis.com/drive/v3/files/${FILE_ID}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (!res.ok) {
    setStatus(`Drive read failed (${res.status}). Ensure file is shared/opened with this app.`);
    return;
  }
  db = await res.json();
  if (!currentVehicleId && db.vehicles.length) {
    currentVehicleId = db.vehicles[0].id;
  }
  document.getElementById("app").style.display = "block";
  populateVehicles();
  render();
  setStatus(`Synced (${db.events.length} events)`);
}

async function saveToDrive() {
  setStatus("Saving changes to Google Drive...");
  db.generated_at = new Date().toISOString().slice(0, 10);
  const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${FILE_ID}?uploadType=media`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(db, null, 2)
  });
  if (!res.ok) {
    setStatus(`Save failed (${res.status})`);
    return false;
  }
  setStatus("Saved to Google Drive at " + new Date().toLocaleTimeString());
  return true;
}

function populateVehicles() {
  const sel = document.getElementById("vehicleSelect");
  sel.innerHTML = db.vehicles.map(v => `<option value="${v.id}">${v.name}</option>`).join("");
  sel.value = currentVehicleId;
  sel.onchange = () => { currentVehicleId = sel.value; render(); };
}

document.getElementById("filterSelect").onchange = () => render();

document.getElementById("btnUpdateOdo").onclick = async () => {
  const v = db.vehicles.find(x => x.id === currentVehicleId);
  const val = parseInt(document.getElementById("odometerInput").value, 10);
  if (!v || isNaN(val)) return;
  v.current_mileage = val;
  if (await saveToDrive()) render();
};

function render() {
  const v = db.vehicles.find(x => x.id === currentVehicleId);
  if (!v) return;
  document.getElementById("odometerInput").value = v.current_mileage || "";
  document.getElementById("vehicleInfo").textContent =
    `VIN: ${v.vin || "N/A"} | Current Mileage: ${(v.current_mileage || 0).toLocaleString()} mi`;

  const filter = document.getElementById("filterSelect").value;
  const items = db.items.filter(i => i.vehicle_id === currentVehicleId);
  const listEl = document.getElementById("itemsList");
  listEl.innerHTML = "";

  for (const item of items) {
    const evs = db.events
      .filter(e => e.item_id === item.id)
      .sort((a, b) => (b.mileage || 0) - (a.mileage || 0) || (b.date || "").localeCompare(a.date || ""));
    const last = evs[0] || null;

    let statusClass = "none", statusLabel = "No Log";
    let detail = item.interval_miles ? `Every ${item.interval_miles.toLocaleString()} mi` : (item.interval_note || item.schedule_group || "");

    if (last) {
      const lastMi = last.mileage != null ? `${last.mileage.toLocaleString()} mi` : "mileage N/A";
      detail += ` | Last: ${last.date || "date N/A"} (${lastMi})`;
      if (item.interval_miles && last.mileage != null && v.current_mileage != null) {
        const nextDue = last.mileage + item.interval_miles;
        const remaining = nextDue - v.current_mileage;
        if (remaining <= 0) {
          statusClass = "due";
          statusLabel = `Overdue by ${Math.abs(remaining).toLocaleString()} mi`;
        } else if (remaining <= Math.max(500, item.interval_miles * 0.15)) {
          statusClass = "soon";
          statusLabel = `Due in ${remaining.toLocaleString()} mi`;
        } else {
          statusClass = "ok";
          statusLabel = `OK (${remaining.toLocaleString()} mi left)`;
        }
      } else {
        statusClass = "ok";
        statusLabel = "Logged";
      }
    }

    if (filter === "due" && statusClass !== "due" && statusClass !== "soon") continue;
    if (filter === "logged" && !last) continue;

    const card = document.createElement("div");
    card.className = "card row";
    card.innerHTML = `
      <div>
        <div><strong>${item.name}</strong> <span class="badge ${statusClass}">${statusLabel}</span></div>
        <div class="muted">${detail}</div>
      </div>
      <button data-item="${item.id}">Log Service</button>
    `;
    card.querySelector("button").onclick = () => openLogModal(item, v.current_mileage);
    listEl.appendChild(card);
  }
}

const dialog = document.getElementById("logDialog");
function openLogModal(item, defaultMileage) {
  document.getElementById("logTitle").textContent = `Log: ${item.name}`;
  document.getElementById("logItemId").value = item.id;
  document.getElementById("logDate").value = new Date().toISOString().slice(0, 10);
  document.getElementById("logMileage").value = defaultMileage || "";
  document.getElementById("logNotes").value = "";
  dialog.showModal();
}

document.getElementById("btnCancelLog").onclick = () => dialog.close();

document.getElementById("logForm").onsubmit = async (e) => {
  e.preventDefault();
  const itemId = document.getElementById("logItemId").value;
  const item = db.items.find(i => i.id === itemId);
  const date = document.getElementById("logDate").value;
  const mileage = parseInt(document.getElementById("logMileage").value, 10);
  const notes = document.getElementById("logNotes").value.trim();

  db.events.push({
    id: `${currentVehicleId}-e-${Date.now()}`,
    vehicle_id: currentVehicleId,
    item_id: itemId,
    item_name: item ? item.name : itemId,
    date,
    mileage,
    recommended_work: false,
    notes,
    raw: `${date}, ${mileage}${notes ? ", " + notes : ""}`
  });

  const v = db.vehicles.find(x => x.id === currentVehicleId);
  if (v && mileage > (v.current_mileage || 0)) {
    v.current_mileage = mileage;
  }

  dialog.close();
  if (await saveToDrive()) render();
};
