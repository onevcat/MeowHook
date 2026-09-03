export function renderOpsDashboard(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#F0C020">
  <title>MEOW / OPS</title>
  <style>
    :root {
      --canvas: #F0F0F0;
      --ink: #121212;
      --paper: #FFFFFF;
      --red: #D02020;
      --blue: #1040C0;
      --yellow: #F0C020;
      --muted: #E0E0E0;
      --border: 4px solid var(--ink);
      --shadow: 8px 8px 0 var(--ink);
      --shadow-small: 4px 4px 0 var(--ink);
      --font: "Avenir Next", "Helvetica Neue", Helvetica, Arial, sans-serif;
    }
    * { box-sizing: border-box; }
    html { background: var(--canvas); }
    body { margin: 0; color: var(--ink); background-color: var(--canvas); font-family: var(--font); font-weight: 500; }
    button, input { font: inherit; }
    button:focus-visible, a:focus-visible { outline: 4px solid var(--blue); outline-offset: 4px; }
    .shell { width: min(1440px, 100%); margin: 0 auto; border-inline: var(--border); background: var(--canvas); overflow: hidden; }
    .poster-head { min-height: 300px; position: relative; display: grid; grid-template-columns: minmax(0, 1fr) 36%; overflow: hidden; border-bottom: var(--border); background: var(--paper); }
    .poster-copy { position: relative; z-index: 2; padding: 30px 32px 36px; }
    .brand { display: inline-flex; align-items: center; gap: 10px; padding: 7px 10px; border: 2px solid var(--ink); background: var(--yellow); box-shadow: var(--shadow-small); font-size: 11px; font-weight: 900; letter-spacing: .18em; }
    .brand-mark { display: inline-flex; gap: 4px; align-items: center; }
    .shape { display: inline-block; width: 13px; height: 13px; border: 2px solid var(--ink); }
    .shape.circle { border-radius: 50%; background: var(--red); }
    .shape.square { background: var(--blue); }
    .shape.triangle { width: 0; height: 0; border-inline: 8px solid transparent; border-bottom: 13px solid var(--yellow); border-top: 0; background: transparent; }
    .eyebrow { margin: 38px 0 9px; font-size: 11px; font-weight: 900; letter-spacing: .2em; }
    h1 { max-width: 820px; margin: 0; font-size: clamp(54px, 10vw, 146px); font-weight: 900; line-height: .78; letter-spacing: -.09em; text-transform: uppercase; }
    h1 .slash { color: var(--red); }
    .head-bottom { display: flex; align-items: end; gap: 16px; margin-top: 27px; }
    .head-bottom p { max-width: 325px; margin: 0; font-size: 13px; font-weight: 700; line-height: 1.35; text-transform: uppercase; }
    .sync-note { margin-left: auto; padding: 7px 9px; border: 2px solid var(--ink); background: var(--blue); color: var(--paper); font-size: 10px; font-weight: 900; letter-spacing: .12em; text-align: right; }
    .poster-art { position: relative; border-left: var(--border); background: var(--blue); overflow: hidden; }
    .poster-art::before { content: ""; position: absolute; width: 68%; aspect-ratio: 1; top: 12%; right: -20%; border: var(--border); border-radius: 50%; background: var(--red); }
    .poster-art::after { content: ""; position: absolute; width: 60%; aspect-ratio: 1; left: 15%; bottom: -9%; border: var(--border); background: var(--yellow); transform: rotate(45deg); }
    .art-square { position: absolute; z-index: 1; width: 48%; aspect-ratio: 1; top: 24%; left: 17%; border: var(--border); background: var(--paper); box-shadow: var(--shadow-small); }
    .art-triangle { position: absolute; z-index: 2; top: 40%; left: 29%; width: 0; height: 0; border-left: 44px solid transparent; border-right: 44px solid transparent; border-bottom: 74px solid var(--ink); }
    .art-triangle::after { content: ""; position: absolute; left: -34px; top: 12px; width: 0; height: 0; border-left: 34px solid transparent; border-right: 34px solid transparent; border-bottom: 56px solid var(--red); }
    .metrics { display: grid; grid-template-columns: repeat(4, 1fr); border-bottom: var(--border); background: var(--yellow); }
    .metric { min-height: 122px; padding: 17px 20px; border-right: var(--border); display: flex; flex-direction: column; justify-content: space-between; }
    .metric:last-child { border-right: 0; }
    .metric-label { font-size: 10px; font-weight: 900; letter-spacing: .17em; text-transform: uppercase; }
    .metric-value { font-size: clamp(30px, 4vw, 53px); font-weight: 900; letter-spacing: -.07em; line-height: .85; }
    .metric-value.compact { font-size: clamp(17px, 2vw, 24px); letter-spacing: -.04em; }
    .agent-section { padding: 30px 32px 35px; border-bottom: var(--border); position: relative; background: var(--canvas); }
    .agent-section::before { content: ""; position: absolute; top: 0; right: 9%; width: 17px; height: 17px; border: 3px solid var(--ink); background: var(--red); transform: translateY(-50%) rotate(45deg); }
    .section-title { display: flex; align-items: baseline; gap: 12px; margin: 0 0 19px; font-size: clamp(26px, 3.5vw, 45px); font-weight: 900; line-height: .85; letter-spacing: -.06em; text-transform: uppercase; }
    .section-number { color: var(--red); font-size: 13px; letter-spacing: .06em; vertical-align: middle; }
    .agent-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
    .agent-card { position: relative; min-height: 252px; padding: 16px; border: var(--border); background: var(--paper); box-shadow: var(--shadow); transition: transform 180ms ease-out; overflow: hidden; }
    .agent-card:hover { transform: translateY(-5px); }
    .agent-card[data-agent="onevclaw"] .agent-index { background: var(--red); }
    .agent-card[data-agent="onevtail"] .agent-index { background: var(--blue); color: var(--paper); }
    .agent-card[data-agent="onevpaw"] .agent-index { background: var(--yellow); }
    .agent-index { position: absolute; top: -4px; right: -4px; width: 44px; height: 44px; border-left: var(--border); border-bottom: var(--border); font-size: 12px; font-weight: 900; display: grid; place-items: center; }
    .agent-identity { display: grid; grid-template-columns: 94px minmax(0, 1fr); gap: 15px; align-items: center; }
    .avatar-frame { width: 94px; height: 94px; border: var(--border); border-radius: 50%; background: var(--muted); overflow: hidden; box-shadow: var(--shadow-small); }
    .avatar-frame img { display: block; width: 100%; height: 100%; object-fit: cover; transition: transform 180ms ease-out; }
    .agent-card:hover .avatar-frame img { transform: scale(1.05); }
    .agent-name { margin: 0 0 8px; font-size: clamp(21px, 2.5vw, 31px); font-weight: 900; letter-spacing: -.07em; line-height: .9; text-transform: uppercase; overflow-wrap: anywhere; }
    .agent-role { font-size: 10px; font-weight: 900; letter-spacing: .14em; text-transform: uppercase; }
    .agent-task { min-height: 54px; margin: 21px 0 0; padding-top: 11px; border-top: 2px solid var(--ink); font-size: 12px; font-weight: 700; line-height: 1.35; }
    .agent-pulse { position: absolute; right: 15px; bottom: 14px; width: 14px; height: 14px; border: 2px solid var(--ink); border-radius: 50%; background: var(--blue); }
    .agent-pulse.running { background: var(--red); animation: pulse 900ms steps(2, end) infinite; }
    .agent-pulse.failed, .agent-pulse.timed_out { background: var(--red); }
    .agent-pulse.cancelled { background: var(--yellow); }
    @keyframes pulse { 50% { transform: scale(.55); } }
    .work-section { border-bottom: var(--border); }
    .work-section.active { background: var(--red); }
    .work-section.history { background: var(--blue); color: var(--paper); }
    .work-inner { padding: 32px; }
    .work-head { display: flex; justify-content: space-between; align-items: end; gap: 18px; margin-bottom: 20px; }
    .work-head p { max-width: 300px; margin: 0; font-size: 11px; font-weight: 900; letter-spacing: .12em; line-height: 1.35; text-align: right; text-transform: uppercase; }
    .work-list { display: grid; gap: 14px; }
    .job { position: relative; border: var(--border); background: var(--paper); color: var(--ink); box-shadow: var(--shadow); transition: transform 180ms ease-out; }
    .job:hover { transform: translateY(-4px); }
    .job-top { min-height: 76px; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: stretch; border-bottom: 2px solid var(--ink); }
    .job-source { min-width: 81px; padding: 12px 9px; border-right: 2px solid var(--ink); background: var(--yellow); display: flex; flex-direction: column; justify-content: space-between; font-size: 10px; font-weight: 900; letter-spacing: .1em; text-transform: uppercase; }
    .job-title { padding: 13px 15px; font-size: clamp(15px, 2.1vw, 20px); font-weight: 900; line-height: 1.05; letter-spacing: -.03em; overflow-wrap: anywhere; }
    .job-body { display: flex; flex-wrap: wrap; gap: 9px 17px; align-items: center; padding: 13px 15px 15px; }
    .job-meta { font-size: 10px; font-weight: 900; letter-spacing: .07em; text-transform: uppercase; }
    .trace { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; word-break: break-all; }
    .agents-row { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
    .agent-chip { display: inline-flex; align-items: center; gap: 7px; padding: 5px 7px; border: 2px solid var(--ink); background: var(--muted); font-size: 10px; font-weight: 900; letter-spacing: .06em; text-transform: uppercase; }
    .agent-chip small { max-width: 205px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; font-weight: 700; letter-spacing: 0; text-transform: none; }
    .status { display: inline-flex; align-items: center; min-height: 22px; padding: 4px 6px; border: 2px solid var(--ink); background: var(--paper); color: var(--ink); font-size: 9px; font-weight: 900; letter-spacing: .1em; line-height: 1; text-transform: uppercase; white-space: nowrap; }
    .status.running { background: var(--red); color: var(--paper); } .status.done, .status.succeeded { background: var(--yellow); } .status.failed, .status.timed_out { background: var(--ink); color: var(--paper); } .status.cancelling { background: var(--blue); color: var(--paper); } .status.cancelled { background: var(--muted); }
    .cancel { min-width: 112px; border: 0; border-left: 2px solid var(--ink); background: var(--ink); color: var(--paper); padding: 10px 13px; font-size: 10px; font-weight: 900; letter-spacing: .12em; text-transform: uppercase; cursor: pointer; box-shadow: inset 0 0 0 0 var(--yellow); transition: background 160ms ease-out, color 160ms ease-out, transform 120ms ease-out; }
    .cancel:hover { background: var(--yellow); color: var(--ink); } .cancel:active { transform: translate(3px, 3px); } .cancel:disabled { cursor: wait; background: var(--muted); color: var(--ink); }
    .empty { min-height: 112px; display: grid; place-items: center; border: var(--border); background: var(--paper); color: var(--ink); box-shadow: var(--shadow); font-size: 12px; font-weight: 900; letter-spacing: .15em; text-transform: uppercase; }
    .history .job-source { background: var(--red); color: var(--paper); }
    .footer { min-height: 108px; position: relative; display: flex; align-items: center; justify-content: space-between; gap: 20px; overflow: hidden; padding: 22px 32px; background: var(--ink); color: var(--paper); }
    .footer strong { position: relative; z-index: 1; font-size: 15px; letter-spacing: -.03em; text-transform: uppercase; } .footer span { position: relative; z-index: 1; font-size: 10px; font-weight: 900; letter-spacing: .14em; text-transform: uppercase; }
    .footer::before { content: ""; position: absolute; right: 13%; width: 104px; aspect-ratio: 1; border-radius: 50%; background: var(--red); } .footer::after { content: ""; position: absolute; right: 4%; width: 70px; aspect-ratio: 1; background: var(--yellow); transform: rotate(45deg); }
    @media (max-width: 850px) { :root { --border: 3px solid var(--ink); --shadow: 6px 6px 0 var(--ink); } .poster-head { grid-template-columns: 1fr 30%; } .poster-copy, .agent-section, .work-inner, .footer { padding-inline: 20px; } .agent-grid { gap: 14px; } .agent-card { min-height: 228px; } .agent-identity { grid-template-columns: 74px minmax(0, 1fr); } .avatar-frame { width: 74px; height: 74px; } .work-head p { display: none; } }
    @media (max-width: 640px) { .shell { border-inline: 0; } .poster-head { min-height: 340px; grid-template-columns: 1fr; } .poster-copy { padding: 21px 18px 25px; } .poster-art { position: absolute; width: 38%; height: 100%; right: 0; top: 0; border-left: var(--border); opacity: .96; } .eyebrow { margin-top: 30px; } h1 { max-width: 280px; font-size: clamp(52px, 20vw, 88px); } .head-bottom { max-width: 275px; flex-wrap: wrap; } .sync-note { margin-left: 0; text-align: left; } .metrics { grid-template-columns: repeat(2, 1fr); } .metric { min-height: 98px; border-bottom: 2px solid var(--ink); } .metric:nth-child(2) { border-right: 0; } .metric:nth-child(n+3) { border-bottom: 0; } .agent-grid { grid-template-columns: 1fr; gap: 16px; } .agent-card { min-height: 199px; } .job-top { grid-template-columns: 70px minmax(0, 1fr); } .cancel { grid-column: 1 / -1; min-height: 45px; border-left: 0; border-top: 2px solid var(--ink); } .job-body { padding: 12px; } .agents-row { margin-left: 0; width: 100%; } .agent-chip { max-width: 100%; } .footer { align-items: start; flex-direction: column; } }
    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 1ms !important; transition-duration: 1ms !important; } }
  </style>
</head>
<body>
  <main class="shell">
    <header class="poster-head">
      <div class="poster-copy">
        <div class="brand"><span class="brand-mark"><i class="shape circle"></i><i class="shape square"></i><i class="shape triangle"></i></span> MEOWHOOK / LOCAL OPS</div>
        <p class="eyebrow">AUTOMATION CONTROL SURFACE · 4310</p>
        <h1>MEOW<span class="slash">/</span>OPS</h1>
        <div class="head-bottom"><p>Live work, agent availability and intervention controls — composed for decisive operations.</p><span class="sync-note" id="stamp" aria-live="polite">SYNCING STATE</span></div>
      </div>
      <div class="poster-art" aria-hidden="true"><i class="art-square"></i><i class="art-triangle"></i></div>
    </header>
    <section class="metrics" aria-label="Operational summary">
      <div class="metric"><span class="metric-label">Active jobs</span><strong class="metric-value" id="metric-active">—</strong></div>
      <div class="metric"><span class="metric-label">Cats online</span><strong class="metric-value" id="metric-cats">—</strong></div>
      <div class="metric"><span class="metric-label">Polling</span><strong class="metric-value compact" id="metric-poll">—</strong></div>
      <div class="metric"><span class="metric-label">History loaded</span><strong class="metric-value" id="metric-history">—</strong></div>
    </section>
    <section class="agent-section" aria-labelledby="agents-title"><h2 class="section-title" id="agents-title"><span class="section-number">01</span> THE THREE CATS</h2><div class="agent-grid" id="agents"></div></section>
    <section class="work-section active" aria-labelledby="active-title"><div class="work-inner"><div class="work-head"><h2 class="section-title" id="active-title"><span class="section-number">02</span> ACTIVE WORK</h2><p>Cancellation is sent to OpenClaw and is only confirmed after it accepts the request.</p></div><div class="work-list" id="active"></div></div></section>
    <section class="work-section history" aria-labelledby="history-title"><div class="work-inner"><div class="work-head"><h2 class="section-title" id="history-title"><span class="section-number">03</span> ARCHIVE / RECENT</h2><p>Persistent operational record from the local MeowHook store.</p></div><div class="work-list" id="recent"></div></div></section>
    <footer class="footer"><strong>FORM FOLLOWS FUNCTION.</strong><span>MeowHook · OpenClaw · Cloudflare Tunnel</span></footer>
  </main>
  <script>
    const cats = {
      onevclaw: { index: '01', role: 'Primary claw', accent: 'red' },
      onevtail: { index: '02', role: 'Tail / delivery', accent: 'blue' },
      onevpaw: { index: '03', role: 'Paw / review', accent: 'yellow' }
    };
    const esc = (value) => String(value ?? '').replace(/[&<>'"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[c]));
    const ago = (value) => { const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000)); if (seconds < 60) return seconds + ' SEC AGO'; if (seconds < 3600) return Math.floor(seconds / 60) + ' MIN AGO'; return Math.floor(seconds / 3600) + ' HR AGO'; };
    const stateClass = (status) => String(status || 'idle').replace(/[^a-z_]/g, '');
    const status = (value) => '<span class="status ' + stateClass(value) + '">' + esc(value || 'idle') + '</span>';
    function renderAgents(data) {
      const active = data.activeJobs.flatMap(job => job.agents.map(agent => Object.assign({}, agent, { job })));
      document.querySelector('#agents').innerHTML = Object.keys(cats).map(id => {
        const cat = cats[id]; const task = active.find(item => item.logicalAgentId === id && item.status !== 'cancelled');
        const polling = data.polling.accounts[id] || {}; const current = task ? task.status : 'idle';
        const taskText = task ? esc(task.job.prompt) : 'STANDING BY · NO ACTIVE MEOWHOOK TASK';
        const pollText = polling.lastSuccessAt ? 'POLL OK · ' + ago(polling.lastSuccessAt) : 'POLL STATUS UNAVAILABLE';
        return '<article class="agent-card" data-agent="' + id + '"><span class="agent-index">' + cat.index + '</span><div class="agent-identity"><div class="avatar-frame"><img src="/ops/assets/' + id + '" alt="Portrait of ' + id + '"></div><div><h3 class="agent-name">' + esc(id) + '</h3><div class="agent-role">' + esc(cat.role) + ' · ' + status(current) + '</div></div></div><p class="agent-task">' + taskText + '</p><span class="agent-role">' + pollText + '</span><i class="agent-pulse ' + stateClass(current) + '" aria-hidden="true"></i></article>';
      }).join('');
    }
    function renderJob(job, isActive) {
      const agents = job.agents.map(agent => '<span class="agent-chip">' + esc(agent.logicalAgentId) + status(agent.status) + (agent.summary ? '<small title="' + esc(agent.summary) + '">' + esc(agent.summary) + '</small>' : '') + '</span>').join('');
      const cancel = isActive ? '<button class="cancel" data-cancel="' + esc(job.traceId) + '" aria-label="Cancel work ' + esc(job.traceId) + '">Cancel work</button>' : '';
      return '<article class="job"><div class="job-top"><div class="job-source"><span>' + esc(job.sourcePlatform) + '</span><span>' + esc(job.eventType.split(".")[0]) + '</span></div><div class="job-title">' + esc(job.prompt || '(no prompt)') + '</div>' + cancel + '</div><div class="job-body"><span class="job-meta">@' + esc(job.actor) + '</span>' + status(job.status) + '<span class="trace">' + esc(job.traceId) + '</span><span class="job-meta">' + ago(job.createdAt) + '</span><div class="agents-row">' + agents + '</div></div></article>';
    }
    function renderJobs(selector, jobs, active) { document.querySelector(selector).innerHTML = jobs.length ? jobs.map(job => renderJob(job, active)).join('') : '<div class="empty">NO RECORDS IN THIS FIELD</div>'; }
    function renderMetrics(data) { const activeCats = new Set(data.activeJobs.flatMap(job => job.agents.filter(agent => agent.status === 'running' || agent.status === 'cancelling').map(agent => agent.logicalAgentId))); const successes = Object.values(data.polling.accounts).filter(value => value.lastSuccessAt).length; document.querySelector('#metric-active').textContent = String(data.activeJobs.length).padStart(2, '0'); document.querySelector('#metric-cats').textContent = String(activeCats.size) + '/3'; document.querySelector('#metric-poll').textContent = successes + '/3 OK'; document.querySelector('#metric-history').textContent = String(data.recentJobs.length).padStart(2, '0'); }
    async function refresh() { const response = await fetch('/ops/api/state', { cache: 'no-store' }); if (!response.ok) throw new Error('STATE REQUEST FAILED'); const data = await response.json(); renderMetrics(data); renderAgents(data); renderJobs('#active', data.activeJobs, true); renderJobs('#recent', data.recentJobs, false); document.querySelector('#stamp').textContent = 'SYNCED ' + new Date(data.now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    document.addEventListener('click', async event => { const button = event.target.closest('[data-cancel]'); if (!button) return; const traceId = button.dataset.cancel; if (!confirm('Cancel all pending agents for ' + traceId + '?')) return; button.disabled = true; try { const response = await fetch('/ops/api/jobs/' + encodeURIComponent(traceId) + '/cancel', { method: 'POST' }); if (!response.ok) throw new Error(await response.text()); await refresh(); } catch (error) { alert('CANCELLATION COULD NOT BE COMPLETED: ' + error.message); button.disabled = false; } });
    refresh().catch(error => { document.querySelector('#stamp').textContent = error.message; });
    setInterval(() => refresh().catch(() => undefined), 3000);
  </script>
</body>
</html>`;
}
