const CLIENT_ID = "242447119913-95a13bkspa607s0i9qm336makj8ghgbk.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/drive.file";
const DB_FILENAME = "vehicle_maintenance.json";

let fileId = localStorage.getItem("vh_tracker_file_id") || null;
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

async function ensureAppOwnedFile() {
  if (fileId) return fileId;

  const q = encodeURIComponent(`name = '${DB_FILENAME}' and trashed = false`);
  const searchRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (searchRes.ok) {
    const data = await searchRes.json();
    if (data.files && data.files.length > 0) {
      fileId = data.files[0].id;
      localStorage.setItem("vh_tracker_file_id", fileId);
      return fileId;
    }
  }

  setStatus("Creating vehicle_maintenance.json in Google Drive...");
  const starterData = {
    generated_at: new Date().toISOString().slice(0, 10),
    vehicles: [],
    items: [],
    events: []
  };
  const boundary = "vh_tracker_boundary";
  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    JSON.stringify({ name: DB_FILENAME, mimeType: "application/json" }) + `\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    JSON.stringify(starterData, null, 2) + `\r\n` +
    `--${boundary}--`;

  const createRes = await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": `multipart/related; boundary=${boundary}`
    },
    body
  });
  if (!createRes.ok) {
    throw new Error(`Could not create Drive file (${createRes.status})`);
  }
  const created = await createRes.json();
  fileId = created.id;
  localStorage.setItem("vh_tracker_file_id", fileId);
  return fileId;
}

async function loadFromDrive() {
  try {
    setStatus("Loading vehicle_maintenance.json from Google Drive...");
    const id = await ensureAppOwnedFile();
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${id}?alt=media`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.status === 404) {
      localStorage.removeItem("vh_tracker_file_id");
      fileId = null;
      return loadFromDrive();
    }
    if (!res.ok) {
      setStatus(`Drive read failed (${res.status}).`);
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
  } catch (err) {
    setStatus(err.message);
  }
}

async function saveToDrive() {
  setStatus("Saving changes to Google Drive...");
  db.generated_at = new Date().toISOString().slice(0, 10);
  const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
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
const searchInput = document.getElementById("searchInput");
if (searchInput) {
  searchInput.oninput = () => render();
}

document.getElementById("btnUpdateOdo").onclick = async () => {
  const v = db.vehicles.find(x => x.id === currentVehicleId);
  const val = parseInt(document.getElementById("odometerInput").value, 10);
  if (!v || isNaN(val)) return;
  v.current_mileage = val;
  if (await saveToDrive()) render();
};

const URGENCY_RANK = { due: 0, soon: 1, ok: 2, none: 3 };

function evaluateItem(item, vehicleMileage) {
  const evs = db.events
    .filter(e => e.item_id === item.id)
    .sort((a, b) => (b.mileage || 0) - (a.mileage || 0) || (b.date || "").localeCompare(a.date || ""));
  const last = evs[0] || null;

  let statusClass = "none";
  let statusLabel = "No Log";
  let detail = item.interval_miles
    ? `Every ${item.interval_miles.toLocaleString()} mi`
    : (item.interval_note || item.schedule_group || "");

  if (last) {
    const lastMi = last.mileage != null ? `${last.mileage.toLocaleString()} mi` : "mileage N/A";
    detail += ` | Last: ${last.date || "date N/A"} (${lastMi})`;
    if (item.interval_miles && last.mileage != null && vehicleMileage != null) {
      const nextDue = last.mileage + item.interval_miles;
      const remaining = nextDue - vehicleMileage;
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

  const isRoutineCheck =
    (item.interval_miles != null && item.interval_miles <= 500) ||
    /check|inspect/i.test(item.schedule_group || "");

  let groupKey = "ok";
  if (isRoutineCheck) {
    groupKey = "checks";
  } else if (statusClass === "due" || statusClass === "soon") {
    groupKey = "attention";
  }

  return { item, last, statusClass, statusLabel, detail, groupKey };
}

function buildItemCard(entry, currentMileage) {
  const { item, statusClass, statusLabel, detail } = entry;
  const card = document.createElement("div");
  card.className = "card row";
  card.innerHTML = `
    <div>
      <div><strong>${item.name}</strong> <span class="badge ${statusClass}">${statusLabel}</span></div>
      <div class="muted">${detail}</div>
    </div>
    <button data-item="${item.id}">Log Service</button>
  `;
  card.querySelector("button").onclick = () => openLogModal(item, currentMileage);
  return card;
}

function buildGroupSection(title, entries, currentMileage, defaultOpen) {
  const details = document.createElement("details");
  details.className = "group";
  details.open = defaultOpen;

  const summary = document.createElement("summary");
  summary.innerHTML = `${title}<span class="group-count">(${entries.length})</span>`;
  details.appendChild(summary);

  const body = document.createElement("div");
  body.className = "group-body";
  for (const entry of entries) {
    body.appendChild(buildItemCard(entry, currentMileage));
  }
  details.appendChild(body);
  return details;
}

function render() {
  const v = db.vehicles.find(x => x.id === currentVehicleId);
  if (!v) return;
  document.getElementById("odometerInput").value = v.current_mileage || "";
  document.getElementById("vehicleInfo").textContent =
    `VIN: ${v.vin || "N/A"} | Current Mileage: ${(v.current_mileage || 0).toLocaleString()} mi`;

  const filter = document.getElementById("filterSelect").value;
  const query = (searchInput ? searchInput.value : "").trim().toLowerCase();
  const items = db.items.filter(i => i.vehicle_id === currentVehicleId);

  const evaluated = items
    .map(item => evaluateItem(item, v.current_mileage))
    .filter(({ item, last, statusClass, detail }) => {
      if (filter === "due" && statusClass !== "due" && statusClass !== "soon") return false;
      if (filter === "logged" && !last) return false;
      if (query) {
        const haystack = `${item.name} ${detail} ${item.schedule_group || ""}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    })
    .sort((a, b) =>
      (URGENCY_RANK[a.statusClass] - URGENCY_RANK[b.statusClass]) ||
      a.item.name.localeCompare(b.item.name)
    );

  const groups = {
    attention: evaluated.filter(e => e.groupKey === "attention"),
    checks: evaluated.filter(e => e.groupKey === "checks"),
    ok: evaluated.filter(e => e.groupKey === "ok")
  };

  const listEl = document.getElementById("itemsList");
  listEl.innerHTML = "";

  if (evaluated.length === 0) {
    listEl.innerHTML = `<div class="muted">No matching maintenance items.</div>`;
    return;
  }

  const hasQueryOrFilter = Boolean(query) || filter !== "all";
  if (groups.attention.length) {
    listEl.appendChild(buildGroupSection("Needs Attention", groups.attention, v.current_mileage, true));
  }
  if (groups.checks.length) {
    listEl.appendChild(buildGroupSection("Routine Checks", groups.checks, v.current_mileage, hasQueryOrFilter));
  }
  if (groups.ok.length) {
    listEl.appendChild(buildGroupSection("Up to Date / History", groups.ok, v.current_mileage, hasQueryOrFilter));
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
