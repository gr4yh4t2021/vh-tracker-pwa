const CLIENT_ID = "242447119913-95a13bkspa607s0i9qm336makj8ghgbk.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/drive.file";
const DB_FILENAME = "vehicle_maintenance.json";
const MAX_UNDO = 20;

let fileId = localStorage.getItem("vh_tracker_file_id") || null;
let accessToken = null;
let tokenClient = null;
let db = null;
let currentVehicleId = null;
let undoStack = [];

const statusEl = document.getElementById("status");
const setStatus = (msg) => { statusEl.textContent = msg; };

const btnUndo = document.getElementById("btnUndo");
function syncUndoButton() {
  if (btnUndo) btnUndo.disabled = undoStack.length === 0;
}

function pushUndoSnapshot() {
  if (!db) return;
  undoStack.push(JSON.parse(JSON.stringify(db)));
  if (undoStack.length > MAX_UNDO) {
    undoStack.shift();
  }
  syncUndoButton();
}

window.addEventListener("load", () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  }
  syncUndoButton();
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

btnUndo.onclick = async () => {
  if (undoStack.length === 0) return;
  const previousDb = undoStack.pop();
  const prevCurrentDb = db;
  db = previousDb;
  if (currentVehicleId && !db.vehicles.some(v => v.id === currentVehicleId)) {
    currentVehicleId = db.vehicles[0] ? db.vehicles[0].id : null;
  }
  syncUndoButton();
  const saved = await saveToDrive();
  if (!saved) {
    undoStack.push(db);
    db = prevCurrentDb;
    syncUndoButton();
    return;
  }
  populateVehicles();
  render();
  setStatus("Undid last change and synced to Google Drive.");
};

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
    undoStack = [];
    syncUndoButton();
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
  pushUndoSnapshot();
  v.current_mileage = val;
  if (await saveToDrive()) {
    render();
  } else {
    db = undoStack.pop();
    syncUndoButton();
  }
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
    Boolean(item.routine_check) ||
    (item.interval_miles != null && item.interval_miles <= 500) ||
    /check|inspect/i.test(item.schedule_group || "");

  let groupKey = "ok";
  if (item.archived) {
    groupKey = "archived";
  } else if (isRoutineCheck) {
    groupKey = "checks";
  } else if (statusClass === "due" || statusClass === "soon") {
    groupKey = "attention";
  }

  return { item, evs, last, statusClass, statusLabel, detail, groupKey };
}

async function toggleArchiveItem(itemId, archive) {
  const item = db.items.find(i => i.id === itemId);
  if (!item) return;

  pushUndoSnapshot();
  item.archived = archive;
  if (await saveToDrive()) {
    render();
  } else {
    db = undoStack.pop();
    syncUndoButton();
  }
}

function buildItemCard(entry, currentVehicle) {
  const { item, evs, statusClass, statusLabel, detail } = entry;

  const card = document.createElement("div");
  card.className = "card";

  const topRow = document.createElement("div");
  topRow.className = "row";

  const leftCol = document.createElement("div");
  const titleLine = document.createElement("div");
  titleLine.className = "item-title-line";

  const nameEl = document.createElement("strong");
  nameEl.textContent = item.name;
  titleLine.appendChild(nameEl);

  const badgeEl = document.createElement("span");
  badgeEl.className = `badge ${statusClass}`;
  badgeEl.textContent = statusLabel;
  titleLine.appendChild(badgeEl);

  const archiveBtn = document.createElement("button");
  archiveBtn.type = "button";
  archiveBtn.className = "small archive-btn";
  archiveBtn.textContent = item.archived ? "Restore" : "Archive";
  archiveBtn.onclick = () => toggleArchiveItem(item.id, !item.archived);
  titleLine.appendChild(archiveBtn);

  const detailEl = document.createElement("div");
  detailEl.className = "muted";
  detailEl.textContent = detail;

  leftCol.appendChild(titleLine);
  leftCol.appendChild(detailEl);

  const logBtn = document.createElement("button");
  logBtn.setAttribute("data-item", item.id);
  logBtn.textContent = "Log Service";
  logBtn.onclick = () => openLogModal(item, currentVehicle);

  topRow.appendChild(leftCol);
  topRow.appendChild(logBtn);
  card.appendChild(topRow);

  if (evs.length > 0) {
    const historyDetails = document.createElement("details");
    historyDetails.className = "history";

    const summary = document.createElement("summary");
    summary.textContent = `History (${evs.length})`;
    historyDetails.appendChild(summary);

    const list = document.createElement("div");
    list.className = "history-list";

    for (const ev of evs.slice(0, 10)) {
      const row = document.createElement("div");
      row.className = "history-row";

      const meta = document.createElement("div");
      const miText = ev.mileage != null ? `${Number(ev.mileage).toLocaleString()} mi` : "mileage N/A";
      const notesText = ev.notes ? ` — ${ev.notes}` : "";
      meta.textContent = `${ev.date || "date N/A"} | ${miText}${notesText}`;

      const actions = document.createElement("div");
      actions.className = "history-actions";

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "small";
      editBtn.textContent = "Edit";
      editBtn.onclick = () => openEditModal(item, ev, currentVehicle);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "small danger";
      delBtn.textContent = "Delete";
      delBtn.onclick = () => deleteEvent(ev.id);

      actions.appendChild(editBtn);
      actions.appendChild(delBtn);

      row.appendChild(meta);
      row.appendChild(actions);
      list.appendChild(row);
    }

    historyDetails.appendChild(list);
    card.appendChild(historyDetails);
  }

  return card;
}

function buildGroupSection(title, entries, currentVehicle, defaultOpen) {
  const details = document.createElement("details");
  details.className = "group";
  details.open = defaultOpen;

  const summary = document.createElement("summary");
  summary.innerHTML = `${title}<span class="group-count">(${entries.length})</span>`;
  details.appendChild(summary);

  const body = document.createElement("div");
  body.className = "group-body";
  for (const entry of entries) {
    body.appendChild(buildItemCard(entry, currentVehicle));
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
    ok: evaluated.filter(e => e.groupKey === "ok"),
    archived: evaluated.filter(e => e.groupKey === "archived")
  };

  const listEl = document.getElementById("itemsList");
  listEl.innerHTML = "";

  if (evaluated.length === 0) {
    listEl.innerHTML = `<div class="muted">No matching maintenance items.</div>`;
    return;
  }

  const hasQueryOrFilter = Boolean(query) || filter !== "all";
  if (groups.attention.length) {
    listEl.appendChild(buildGroupSection("Needs Attention", groups.attention, v, true));
  }
  if (groups.checks.length) {
    listEl.appendChild(buildGroupSection("Routine Checks", groups.checks, v, hasQueryOrFilter));
  }
  if (groups.ok.length) {
    listEl.appendChild(buildGroupSection("Up to Date / History", groups.ok, v, hasQueryOrFilter));
  }
  if (groups.archived.length) {
    listEl.appendChild(buildGroupSection("Archived", groups.archived, v, hasQueryOrFilter));
  }
}

const dialog = document.getElementById("logDialog");
const logMileageInput = document.getElementById("logMileage");
const logErrorEl = document.getElementById("logError");

function setLogError(msg) {
  if (!logErrorEl) return;
  logErrorEl.textContent = msg || "";
  logErrorEl.style.display = msg ? "block" : "none";
}

function applyOdometerCap(vehicle) {
  const cap = vehicle && vehicle.current_mileage != null ? Number(vehicle.current_mileage) : null;
  if (cap != null && !isNaN(cap)) {
    logMileageInput.max = String(cap);
  } else {
    logMileageInput.removeAttribute("max");
  }
  return cap;
}

function openLogModal(item, vehicle) {
  document.getElementById("logTitle").textContent = `Log: ${item.name}`;
  document.getElementById("logEventId").value = "";
  document.getElementById("logItemId").value = item.id;
  document.getElementById("logDate").value = new Date().toISOString().slice(0, 10);
  const cap = applyOdometerCap(vehicle);
  logMileageInput.value = cap != null ? cap : "";
  document.getElementById("logNotes").value = "";
  setLogError("");
  dialog.showModal();
}

function openEditModal(item, ev, vehicle) {
  document.getElementById("logTitle").textContent = `Edit Log: ${item.name}`;
  document.getElementById("logEventId").value = ev.id;
  document.getElementById("logItemId").value = item.id;
  document.getElementById("logDate").value = ev.date || new Date().toISOString().slice(0, 10);
  applyOdometerCap(vehicle);
  logMileageInput.value = ev.mileage != null ? ev.mileage : "";
  document.getElementById("logNotes").value = ev.notes || "";
  setLogError("");
  dialog.showModal();
}

async function deleteEvent(eventId) {
  const idx = db.events.findIndex(e => e.id === eventId);
  if (idx === -1) return;
  const ev = db.events[idx];
  const confirmed = window.confirm(
    `Delete log entry for "${ev.item_name || ev.item_id}" on ${ev.date || "date N/A"} (${ev.mileage ?? "N/A"} mi)?`
  );
  if (!confirmed) return;

  pushUndoSnapshot();
  db.events.splice(idx, 1);
  if (await saveToDrive()) {
    render();
  } else {
    db = undoStack.pop();
    syncUndoButton();
  }
}

document.getElementById("btnCancelLog").onclick = () => dialog.close();

document.getElementById("logForm").onsubmit = async (e) => {
  e.preventDefault();
  const eventId = document.getElementById("logEventId").value.trim();
  const itemId = document.getElementById("logItemId").value;
  const item = db.items.find(i => i.id === itemId);
  const date = document.getElementById("logDate").value;
  const mileage = parseInt(logMileageInput.value, 10);
  const notes = document.getElementById("logNotes").value.trim();

  if (isNaN(mileage) || mileage < 0) {
    setLogError("Enter a valid non-negative odometer reading.");
    return;
  }

  const v = db.vehicles.find(x => x.id === currentVehicleId);
  const maxMileage = v && v.current_mileage != null ? Number(v.current_mileage) : null;
  if (maxMileage != null && !isNaN(maxMileage) && mileage > maxMileage) {
    setLogError(`Service odometer (${mileage.toLocaleString()} mi) cannot exceed current odometer (${maxMileage.toLocaleString()} mi).`);
    return;
  }

  pushUndoSnapshot();

  if (eventId) {
    const existing = db.events.find(ev => ev.id === eventId);
    if (existing) {
      existing.date = date;
      existing.mileage = mileage;
      existing.notes = notes;
      existing.raw = `${date}, ${mileage}${notes ? ", " + notes : ""}`;
    }
  } else {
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
  }

  dialog.close();
  if (await saveToDrive()) {
    render();
  } else {
    db = undoStack.pop();
    syncUndoButton();
  }
};


const itemDialog = document.getElementById("itemDialog");
const itemErrorEl = document.getElementById("itemError");
const itemLogDateInput = document.getElementById("itemLogDate");
const itemLogMileageInput = document.getElementById("itemLogMileage");

function setItemError(msg) {
  if (!itemErrorEl) return;
  itemErrorEl.textContent = msg || "";
  itemErrorEl.style.display = msg ? "block" : "none";
}

const btnAddItem = document.getElementById("btnAddItem");
if (btnAddItem) {
  btnAddItem.onclick = () => {
    if (!currentVehicleId || !db) return;
    const v = db.vehicles.find(x => x.id === currentVehicleId);
    const cap = v && v.current_mileage != null ? Number(v.current_mileage) : null;

    document.getElementById("itemName").value = "";
    document.getElementById("itemIntervalMiles").value = "";
    document.getElementById("itemScheduleGroup").value = "";
    document.getElementById("itemRoutineCheck").checked = false;
    itemLogDateInput.value = "";
    itemLogMileageInput.value = "";

    if (cap != null && !isNaN(cap)) {
      itemLogMileageInput.max = String(cap);
    } else {
      itemLogMileageInput.removeAttribute("max");
    }

    setItemError("");
    itemDialog.showModal();
  };
}

document.getElementById("btnCancelItem").onclick = () => itemDialog.close();

document.getElementById("itemForm").onsubmit = async (e) => {
  e.preventDefault();
  if (!currentVehicleId || !db) return;

  const name = document.getElementById("itemName").value.trim();
  const intervalRaw = document.getElementById("itemIntervalMiles").value.trim();
  const scheduleGroup = document.getElementById("itemScheduleGroup").value.trim();
  const routineCheck = document.getElementById("itemRoutineCheck").checked;
  const logDate = itemLogDateInput.value.trim();
  const logMileageRaw = itemLogMileageInput.value.trim();

  if (!name) {
    setItemError("Enter a maintenance item name.");
    return;
  }

  let intervalMiles = null;
  if (intervalRaw !== "") {
    intervalMiles = parseInt(intervalRaw, 10);
    if (isNaN(intervalMiles) || intervalMiles <= 0) {
      setItemError("Replacement interval miles must be a positive number.");
      return;
    }
  }

  const hasInitialLog = logDate !== "" || logMileageRaw !== "";
  let logMileage = null;
  if (hasInitialLog) {
    if (logMileageRaw === "") {
      setItemError("Enter a Mileage for the first service log (or clear the Date).");
      return;
    }
    logMileage = parseInt(logMileageRaw, 10);
    if (isNaN(logMileage) || logMileage < 0) {
      setItemError("Enter a valid non-negative odometer reading for the first service log.");
      return;
    }
    const v = db.vehicles.find(x => x.id === currentVehicleId);
    const maxMileage = v && v.current_mileage != null ? Number(v.current_mileage) : null;
    if (maxMileage != null && !isNaN(maxMileage) && logMileage > maxMileage) {
      setItemError(`Service odometer (${logMileage.toLocaleString()} mi) cannot exceed current odometer (${maxMileage.toLocaleString()} mi).`);
      return;
    }
  }

  if (!Array.isArray(db.items)) db.items = [];
  if (!Array.isArray(db.events)) db.events = [];

  const now = Date.now();
  const newItem = {
    id: `${currentVehicleId}-i-${now}`,
    vehicle_id: currentVehicleId,
    name,
    interval_miles: intervalMiles,
    schedule_group: scheduleGroup || (routineCheck ? "Routine Check" : ""),
    routine_check: routineCheck,
    archived: false
  };

  pushUndoSnapshot();
  db.items.push(newItem);

  if (hasInitialLog) {
    const finalDate = logDate || new Date().toISOString().slice(0, 10);
    db.events.push({
      id: `${currentVehicleId}-e-${now + 1}`,
      vehicle_id: currentVehicleId,
      item_id: newItem.id,
      item_name: newItem.name,
      date: finalDate,
      mileage: logMileage,
      recommended_work: false,
      notes: "",
      raw: `${finalDate}, ${logMileage}`
    });
  }

  itemDialog.close();

  if (await saveToDrive()) {
    render();
  } else {
    db = undoStack.pop();
    syncUndoButton();
  }
};
