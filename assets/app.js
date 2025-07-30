(function(){
  // DOM Elements
  const skuInput = document.getElementById('sku');
  const startTimeInput = document.getElementById('startTime');
  const nPointsInput = document.getElementById('nPoints');
  const capInfoElement = document.getElementById('capInfo');
  const tableElement = document.getElementById('matrix');
  const modeInput = document.getElementById('mode');
  let chartInstance;

  // Application State
  const state = {
    skuCapacityPerSecond: 2,
    startTime: "10:00",
    nPoints: 60,
    interactiveCUs: [],
    backgroundCUs: [],
    interactiveCUsStr: [],
    backgroundCUsStr: []
  };

  // Initialize input arrays in state
  function initInputs() {
    state.interactiveCUs = Array(state.nPoints).fill(0);
    state.backgroundCUs = Array(state.nPoints).fill(0);
    state.interactiveCUsStr = Array(state.nPoints).fill("");
    state.backgroundCUsStr = Array(state.nPoints).fill("");
  }

  // Generate time labels for the table/chart
  function getTimeLabels() {
    const [hh, mm] = state.startTime.split(":").map(Number);
    const labels = [];
    let t = new Date(2000, 0, 1, hh || 0, mm || 0, 0, 0);
    for (let i = 0; i < state.nPoints; i++) {
      labels.push(t.toTimeString().slice(0, 8));
      t = new Date(t.getTime() + 30000);
    }
    return labels;
  }

  // Compute all derived metrics for the simulation
  function computeMetrics() {
    const perSecond = state.skuCapacityPerSecond;
    const per30Seconds = perSecond * 30;
    const per10Minutes = perSecond * 10 * 60;
    const perHour = perSecond * 3600;
    const interactiveCUs = [...state.interactiveCUs];
    const backgroundCUs = [...state.backgroundCUs];

    // Smooth background CUs over a 24h window (2880 points)
    const backgroundCUsSmoothed = Array(state.nPoints).fill(0);
    let sum = 0;
    for (let i = 0; i < state.nPoints; i++) {
      sum += backgroundCUs[i];
      if (i >= 2880) sum -= backgroundCUs[i - 2880];
      backgroundCUsSmoothed[i] = sum / Math.min(i + 1, 2880);
    }

    // Calculate totals and policy metrics
    const totalCUs = interactiveCUs.map((v, i) => v + backgroundCUsSmoothed[i]);
    const totalCUsWithCarry = Array(state.nPoints).fill(0);
    const carryForward = Array(state.nPoints).fill(0);
    const overage = Array(state.nPoints).fill(0);
    const burndown = Array(state.nPoints).fill(0);
    const providedCUs = Array(state.nPoints).fill(per30Seconds);

    for (let i = 0; i < state.nPoints; i++) {
      totalCUsWithCarry[i] = totalCUs[i] + (i > 0 ? carryForward[i - 1] : 0);
      if (totalCUs[i] > providedCUs[i]) overage[i] = totalCUs[i] - providedCUs[i];
      carryForward[i] = totalCUsWithCarry[i] > providedCUs[i] ? totalCUsWithCarry[i] - providedCUs[i] : 0;
      if (i > 0 && carryForward[i - 1] > 0) {
        const headroom = Math.max(providedCUs[i] - totalCUs[i], 0);
        burndown[i] = -Math.max(0, Math.min(carryForward[i - 1], headroom));
      }
    }

    const percentUsage = totalCUs.map((v, i) => providedCUs[i] ? v / providedCUs[i] : 0);
    const percentUsageInclCarry = totalCUsWithCarry.map((v, i) => providedCUs[i] ? v / providedCUs[i] : 0);

    // Policy text for each timepoint
    const policyText = totalCUsWithCarry.map((v, i) => {
      if (!isFinite(v)) return "";
      if (v > 24 * 6 * per10Minutes) return "Back. Rejection";
      if (v > 6 * per10Minutes) return "Int. Rejection";
      if (carryForward[i] > per10Minutes) return "Delay";
      if (v > providedCUs[i]) return "Overage";
      return "";
    });

    return {
      perSecond,
      per30Seconds,
      per10Minutes,
      perHour,
      timeLabels: getTimeLabels(),
      interactiveCUs,
      backgroundCUs,
      backgroundCUsSmoothed,
      totalCUs,
      totalCUsWithCarry,
      providedCUs,
      percentUsage,
      percentUsageInclCarry,
      overage,
      carryForward,
      burndown,
      policyText
    };
  }

  // Format value as integer
  function formatValue(v) { return Math.round(v); }
  // Format value as percent string
  function formatPercent(v) { return Math.round(v * 100) + " %"; }

  // Return CSS class for policy text
  function getPolicyClass(txt) {
    if (txt === "Overage") return "pol-over";
    if (txt === "Delay") return "pol-delay";
    if (txt === "Int. Rejection") return "pol-intrej";
    if (txt === "Back. Rejection") return "pol-backrej";
    return "";
  }

  // Update the capacity info display
  function updateCapacityInfoDisplay(metrics) {
    capInfoElement.innerHTML = `
      <span><b>${formatValue(metrics.perSecond)}</b> CU/s</span>
      <span class="cap-dot">·</span>
      <span><b>${formatValue(metrics.per30Seconds)}</b> CU/30s</span>
      <span class="cap-dot">·</span>
      <span><b>${formatValue(metrics.per10Minutes)}</b> CU/10min</span>
      <span class="cap-dot">·</span>
      <span><b>${formatValue(metrics.perHour)}</b> CU/h</span>
    `;
  }

  // Render the main table with all metrics and inputs
  function renderTable(metrics) {
    const {
      timeLabels,
      interactiveCUs,
      backgroundCUs,
      backgroundCUsSmoothed,
      totalCUs,
      totalCUsWithCarry,
      providedCUs,
      percentUsage,
      percentUsageInclCarry,
      overage,
      carryForward,
      burndown,
      policyText
    } = metrics;

    let html = "<thead><tr><th>Metric</th>" +
      timeLabels.map(t => `<th>${t}</th>`).join("") +
      "</tr></thead><tbody>";

    // Helper to render a row
    function renderRow(label, kind, data, dataStr) {
      html += `<tr><th>${label}</th>`;
      for (let i = 0; i < state.nPoints; i++) {
        if (kind === "input-inter" || kind === "input-back") {
          const valStr = (dataStr[i] !== undefined) ? dataStr[i] : "";
          const inputKind = kind === "input-inter" ? "inter" : "back";
          html += `<td><input class="input-small" data-kind="${inputKind}" data-idx="${i}" value="${valStr}"></td>`;
        } else {
          if (label === "Policy (text)") {
            const txt = data[i] || "";
            html += `<td class="${getPolicyClass(txt)}">${txt}</td>`;
          } else {
            let cls = "";
            let val = data[i];
            if (kind === "pct" && val > 1) cls = "percent-high";
            html += `<td class="${cls}">${kind === "pct" ? formatPercent(val) : (val ? formatValue(val) : "")}</td>`;
          }
        }
      }
      html += "</tr>";
    }

    // Render all rows
    renderRow("Interactive CUs (input)", "input-inter", interactiveCUs, state.interactiveCUsStr);
    renderRow("Background CUs (input)", "input-back", backgroundCUs, state.backgroundCUsStr);
    renderRow("Background CUs (smoothed)", "val", backgroundCUsSmoothed);
    renderRow("Total CUs (timepoint)", "val", totalCUs);
    renderRow("Total CUs + overage", "val", totalCUsWithCarry);
    renderRow("CUs provided (SKU/30s)", "val", providedCUs);
    renderRow("% use", "pct", percentUsage);
    renderRow("% use (incl. carryforward)", "pct", percentUsageInclCarry);
    renderRow("Overage from timepoint", "val", overage);
    renderRow("Carryforward CUs", "val", carryForward);
    renderRow("Burndown CUs", "val", burndown);
    renderRow("Policy (text)", "val", policyText);

    html += "</tbody>";
    tableElement.innerHTML = html;
  }

  // Attach input event listeners to table inputs
  function attachInputListeners() {
    tableElement.querySelectorAll('input').forEach(input => {
      input.addEventListener('input', e => {
        const kind = e.target.dataset.kind;
        const idx = +e.target.dataset.idx;
        const s = e.target.value;
        const v = s.trim() === "" ? 0 : +s;
        if (kind === "inter") {
          state.interactiveCUsStr[idx] = s;
          state.interactiveCUs[idx] = isFinite(v) ? v : 0;
        } else {
          state.backgroundCUsStr[idx] = s;
          state.backgroundCUs[idx] = isFinite(v) ? v : 0;
        }
        updateDerivedOnly();
      });
    });
  }

  // Update only derived values in the table (not inputs)
  function updateDerivedOnly() {
    const metrics = computeMetrics();
    updateTableDerived(metrics);
    renderChart(metrics);
  }

  // Update only the derived rows in the table (not input rows)
  function updateTableDerived(metrics) {
    const {
      backgroundCUsSmoothed,
      totalCUs,
      totalCUsWithCarry,
      providedCUs,
      percentUsage,
      percentUsageInclCarry,
      overage,
      carryForward,
      burndown,
      policyText
    } = metrics;

    const rows = tableElement.querySelectorAll('tbody tr');
    const sets = [
      backgroundCUsSmoothed,
      totalCUs,
      totalCUsWithCarry,
      providedCUs,
      percentUsage,
      percentUsageInclCarry,
      overage,
      carryForward,
      burndown,
      policyText
    ];
    const kinds = ["val", "val", "val", "val", "pct", "pct", "val", "val", "val", "text"];
    const offset = 2; // skip input rows

    for (let r = 0; r < sets.length; r++) {
      const cells = rows[offset + r].querySelectorAll('td');
      for (let i = 0; i < cells.length; i++) {
        const v = sets[r][i];
        if (kinds[r] === "pct") {
          cells[i].textContent = v ? formatPercent(v) : "";
          cells[i].classList.toggle("percent-high", v > 1);
        } else if (kinds[r] === "text") {
          const txt = v || "";
          cells[i].textContent = txt;
          cells[i].className = getPolicyClass(txt);
        } else {
          cells[i].textContent = v ? formatValue(v) : "";
          cells[i].classList.remove("percent-high");
        }
      }
    }
  }

  // Render the chart using Chart.js
  function renderChart(metrics) {
    const {
      timeLabels,
      interactiveCUs,
      backgroundCUsSmoothed,
      providedCUs,
      per30Seconds,
      per10Minutes
    } = metrics;
    const mode = modeInput.value;
    const labels = timeLabels;
    const dataBack = mode === "pct"
      ? backgroundCUsSmoothed.map((v, i) => providedCUs[i] ? v / providedCUs[i] * 100 : 0)
      : backgroundCUsSmoothed;
    const dataInter = mode === "pct"
      ? interactiveCUs.map((v, i) => providedCUs[i] ? v / providedCUs[i] * 100 : 0)
      : interactiveCUs;

    const overLimit = mode === "pct" ? 100 : per30Seconds;
    const delayLimit = mode === "pct" ? (per10Minutes / per30Seconds) * 100 : per10Minutes;
    const rejectIntLimit = mode === "pct" ? (6 * per10Minutes / per30Seconds) * 100 : 6 * per10Minutes;
    const rejectBackLimit = mode === "pct" ? (24 * 6 * per10Minutes / per30Seconds) * 100 : 24 * 6 * per10Minutes;

    const maxVal = Math.max(...dataBack.concat(dataInter));
    const showDelay = maxVal > overLimit;
    const showIntReject = maxVal > rejectIntLimit;
    const showBackReject = maxVal > rejectBackLimit;

    const ctx = document.getElementById('chart').getContext('2d');
    if (chartInstance) chartInstance.destroy();
    chartInstance = new Chart(ctx, {
      data: {
        labels,
        datasets: [
          {
            type: 'bar',
            label: 'Background CUs (smoothed)',
            data: dataBack,
            backgroundColor: 'rgba(30,144,255,0.6)',
            stack: 'stack1'
          },
          {
            type: 'bar',
            label: 'Interactive CUs',
            data: dataInter,
            backgroundColor: 'rgba(255,99,132,0.6)',
            stack: 'stack1'
          },
          {
            type: 'line',
            label: 'Overage limit',
            data: Array(labels.length).fill(overLimit),
            borderColor: getComputedStyle(document.documentElement).getPropertyValue('--over').trim(),
            borderWidth: 3,
            fill: false,
            pointRadius: 0
          },
          ...(showDelay ? [{
            type: 'line',
            label: 'Interactive delay limit',
            data: Array(labels.length).fill(delayLimit),
            borderColor: getComputedStyle(document.documentElement).getPropertyValue('--delay').trim(),
            borderWidth: 1,
            fill: false,
            pointRadius: 0
          }] : []),
          ...(showIntReject ? [{
            type: 'line',
            label: 'Interactive rejection limit',
            data: Array(labels.length).fill(rejectIntLimit),
            borderColor: getComputedStyle(document.documentElement).getPropertyValue('--intrej').trim(),
            borderWidth: 1,
            fill: false,
            pointRadius: 0
          }] : []),
          ...(showBackReject ? [{
            type: 'line',
            label: 'Background rejection limit',
            data: Array(labels.length).fill(rejectBackLimit),
            borderColor: getComputedStyle(document.documentElement).getPropertyValue('--backrej').trim(),
            borderWidth: 1,
            fill: false,
            pointRadius: 0
          }] : [])
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: 'bottom' },
          tooltip: {
            callbacks: {
              label: (context) => {
                const raw = Math.round(context.raw);
                return `${context.dataset.label}: ${mode === "pct" ? raw + " %" : raw + " CUs"}`;
              }
            }
          }
        },
        scales: {
          x: { stacked: true, display: true },
          y: {
            stacked: true,
            beginAtZero: true,
            title: { display: true, text: mode === "pct" ? "%" : "CUs" }
          }
        }
      }
    });
  }

  // Main render function
  function render() {
    const metrics = computeMetrics();
    updateCapacityInfoDisplay(metrics);
    renderTable(metrics);
    attachInputListeners();
    renderChart(metrics);
  }

  // Event listeners for controls
  skuInput.addEventListener('change', () => {
    state.skuCapacityPerSecond = +skuInput.value;
    render();
  });
  startTimeInput.addEventListener('change', () => {
    state.startTime = startTimeInput.value;
    render();
  });
  nPointsInput.addEventListener('change', () => {
    const n = Math.max(10, Math.min(2880, +nPointsInput.value || 60));
    state.nPoints = n;
    initInputs();
    render();
  });
  modeInput.addEventListener('change', () => { updateDerivedOnly(); });


  // Initial setup
  initInputs();
  render();
})();