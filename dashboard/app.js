const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(value || 0) / 1e6);
const date = value => value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const statusNames = new Set(['queued', 'processing', 'retry', 'posting', 'uncertain', 'replied', 'preview', 'failed', 'ignored', 'ready', 'refreshing', 'reauthorize']);
const badge = value => `<span class="badge ${statusNames.has(value) ? value : ''}">${escape(value)}</span>`;
const state = { source: 'production', page: 0, q: '', status: 'all', selected: null, rows: [], generation: 0, detailGeneration: 0, loading: false };
async function api(path) {
  const response = await fetch(path, { cache: 'no-store' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not load dashboard data.');
  return result;
}
function placeholder(text) { return `<div class="empty"><span class="empty-symbol">◇</span><p>${escape(text)}</p></div>`; }
function showError(error) { $('#error').textContent = error.message; $('#error').hidden = false; }
function metric(label, value, note, accent = false) { return `<div class="metric ${accent ? 'accent' : ''}"><div class="metric-label">${label}</div><div class="metric-value">${value}</div><div class="metric-note">${note}</div></div>`; }
function renderOverview(data) {
  const counts = Object.fromEntries(data.counts.map(item => [item.status, Number(item.count)]));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const attention = (counts.failed || 0) + (counts.uncertain || 0) + (counts.retry || 0);
  const ledger = data.ledger;
  $('#metrics').innerHTML = metric('Requests recorded', total.toLocaleString(), state.source === 'preview' ? 'Private fixture conversations · all time' : 'Production invocations · all time') +
    metric('Needs attention', attention, `${counts.failed || 0} failed · ${counts.uncertain || 0} uncertain · ${counts.retry || 0} retrying`) +
    metric('Committed this month', ledger ? money(ledger.committed) : '—', 'Includes hosting allocation & reservations') +
    metric('Budget remaining', ledger ? money(Math.max(0, ledger.ceiling - ledger.committed)) : '—', ledger ? `Of ${money(ledger.ceiling)} · this ledger only` : 'No monthly ledger recorded', true);
  $('#month').textContent = `${data.month} / UTC MONTH`;
  $('#spending').innerHTML = ledger ? `<progress class="budget-bar" max="${Number(ledger.ceiling) || 1}" value="${Number(ledger.committed)}" aria-label="Monthly budget committed"></progress>
    <div class="ledger-line"><span>Hosting allocation</span><strong>${money(ledger.hosting)}</strong></div>
    ${data.stages.map(stage => `<div class="ledger-line"><span class="stage-title">${escape(stage.stage)}</span><strong>${money(stage.committed)}</strong></div>`).join('')}
    <div class="ledger-line total"><span>Committed</span><strong>${money(ledger.committed)}</strong></div>
    <div class="ledger-line"><span>Of which, reserved</span><strong>${money(ledger.pending)}</strong></div>
    <p class="footnote">Reserved amounts are already included above. They remain until a paid attempt's cost is reconciled. This is an application ledger, not a provider invoice.${state.source === 'preview' ? ' Fixture X reads are charged here as estimates; no paid X reads were made.' : ''}</p>` : '<p class="muted">No spending ledger for this UTC month.</p>';
  const config = data.config;
  $('#system').innerHTML = `<div class="control-line"><span>Processing</span>${badge(config.processing ? 'enabled' : 'disabled')}</div><div class="control-line"><span>Public posting</span>${badge(config.posting ? 'enabled' : 'disabled')}</div>
    <div class="divider"></div><p class="model-label">01 / Question preparation</p><p class="model">${escape(config.preparation)}</p><p class="model-label">02 / Jev evaluates the evidence</p><p class="model">${escape(config.evaluation)}</p>
    <div class="control-line"><span>Allowed requesters</span><strong>${config.publicAccess ? 'Everyone' : config.allowedUsers.length}</strong></div><div class="control-line"><span>Context budget / request</span><strong>${money(config.contextBudget * 1e6)}</strong></div>
    <p class="footnote">From local wrangler.jsonc; deployed settings may differ. Both models are configured for AI Gateway Unified Billing. Preview mode always disables posting.</p>`;
  $('#connection').innerHTML = state.source === 'preview' ? '<p class="muted">Private tests use fixture X data. They do not read or post to X.</p><p class="footnote">Switch to Production to inspect stored authorization metadata.</p>' : data.oauth ? `<div class="control-line"><span>Stored token state</span>${badge(data.oauth.state)}</div><div class="control-line"><span>Expires</span><strong>${escape(date(data.oauth.expires_at))}</strong></div><div class="control-line"><span>Refresh failures</span><strong>${Number(data.oauth.failures)}</strong></div><p class="footnote">Metadata from D1, checked ${escape(date(data.checkedAt))}. This does not verify X access or webhook delivery.</p>` : '<p class="muted">No stored authorization record.</p>';
  $('#links').innerHTML = `<a href="${escape(config.workerUrl)}" target="_blank" rel="noopener noreferrer">Worker logs <span>↗</span></a><a href="${escape(config.gatewayUrl)}" target="_blank" rel="noopener noreferrer">AI Gateway <span>↗</span></a><a href="${escape(config.xUrl)}" target="_blank" rel="noopener noreferrer">X credits & billing <span>↗</span></a>`;
  $('#updated').textContent = `Checked ${new Date(data.checkedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
}
function renderRows(data) {
  state.rows = data.rows;
  $('#request-count').textContent = data.total;
  $('#requests').innerHTML = data.rows.length ? data.rows.map(row => `<button class="request ${row.id === state.selected ? 'selected' : ''}" data-request="${escape(row.id)}" aria-pressed="${row.id === state.selected}"><div><div class="request-title">${escape(row.question || row.reply_text || 'Request without saved question text')}</div><div class="request-meta">${escape(row.id)} · ${Number(row.attempts)} queue attempts</div></div><div class="request-right">${badge(row.status)}<div class="request-time">${escape(date(row.updated_at))}</div></div></button>`).join('') : `<div class="empty"><span class="empty-symbol">${state.source === 'production' ? '◎' : '◇'}</span><h3>${state.q || state.status !== 'all' ? 'No matching requests' : state.source === 'production' ? 'No production requests yet' : 'No private tests recorded'}</h3><p>${state.q || state.status !== 'all' ? 'Try another search or status filter.' : state.source === 'production' ? 'Accepted invocations will appear here as the bot receives them.<br>You can already explore the private model tests.' : 'Run npm run preview:live to record a paid model test.<br>It uses fixture X data and never posts.'}</p>${state.source === 'production' && !state.q && state.status === 'all' ? '<button class="button" id="view-tests">Explore private tests →</button>' : ''}</div>`;
  $('#page-label').textContent = data.total ? `${data.page * data.pageSize + 1}–${Math.min((data.page + 1) * data.pageSize, data.total)} of ${data.total}` : '0 requests';
  $('#previous').disabled = state.page === 0;
  $('#next').disabled = (state.page + 1) * data.pageSize >= data.total;
  $('#view-tests')?.addEventListener('click', () => switchSource('preview'));
  document.querySelectorAll('[data-request]').forEach(button => button.addEventListener('click', () => selectRequest(button.dataset.request)));
}
function renderDetail(record) {
  const checkpoint = record.checkpoint || {};
  const context = checkpoint.context;
  const prepared = checkpoint.prepared;
  const result = checkpoint.result;
  const question = record.event?.post?.text || prepared?.question || 'No question saved';
  const raw = escape(JSON.stringify({ event: record.event, checkpoint: record.checkpoint }, null, 2));
  const spend = record.spend || [];
  const total = spend.reduce((sum, row) => sum + Number(row.actual ?? row.reserved), 0);
  const posts = context?.posts || [];
  const steps = [
    { title: 'Conversation context', done: !!context, body: context ? `<p>${posts.length} posts saved · ${context.complete ? 'Ancestor chain complete' : 'Incomplete ancestor chain'}</p><details><summary>Read the conversation</summary>${posts.map(post => `<article class="context-post"><p class="author">${escape(post.author || post.authorId)} · ${escape(post.id)}</p><p>${escape(post.text)}</p>${post.media?.length ? `<p class="footnote">${post.media.length} media attachment(s)</p>` : ''}</article>`).join('')}</details>${context.limitations?.length ? `<p class="footnote">Limitations: ${escape(context.limitations.join('; '))}</p>` : ''}${context.missing?.length ? `<p class="footnote">Missing ancestors: ${escape(context.missing.join(', '))}</p>` : ''}` : '<p>No context checkpoint saved.</p>' },
    { title: 'Question preparation', done: !!prepared, body: prepared ? `<p>${escape(prepared.question)}</p><p class="footnote">${prepared.inferred ? 'Inferred question' : 'Explicit question'} · ${prepared.condensed ? 'Context condensed' : 'Context not condensed'} · ${prepared.evaluable ? 'Evaluable' : 'Not evaluable'}</p>${(prepared.questions || []).map(item => `<details><summary>${escape(item.label || item.id)} · ${escape(item.type)}</summary><p>${escape(item.instructions)}</p>${(item.options || item.levels || []).map(option => `<div class="context-post"><p class="author">${escape(option.label || option.id)}</p><p>${escape(option.description)}</p></div>`).join('')}</details>`).join('')}${prepared.imageDescriptions?.length ? `<details><summary>Image descriptions</summary>${prepared.imageDescriptions.map(item => `<p>${escape(item.description)}</p>`).join('')}</details>` : ''}` : '<p>No preparation checkpoint saved.</p>' },
    { title: 'Jev evaluates the evidence', done: !!result, body: result ? `<p>${escape(result.model || 'Jev')} ${result.usage ? `· ${Number(result.usage.input_tokens).toLocaleString()} input / ${Number(result.usage.output_tokens).toLocaleString()} output tokens` : ''}</p>${Object.entries(result.answers || {}).map(([id, answer]) => { const definition = prepared?.questions?.find(q => q.id === id); const options = definition?.options || definition?.levels || []; const label = key => options.find(option => String(option.id) === String(key))?.label || key; return `<div class="answer-card"><p class="author">${escape(definition?.label || id)}</p><p>${escape(answer.type === 'choice' ? label(answer.choice) : answer.type === 'score' ? answer.score : answer.noul)}</p>${Object.entries(answer.probabilities || {}).map(([key, value]) => `<div class="distribution"><span>${escape(label(key))}</span><progress class="budget-bar" max="1" value="${Math.max(0, Math.min(1, Number(value) || 0))}" aria-label="${escape(label(key))}"></progress><span>${Math.round(Number(value) * 100)}%</span></div>`).join('')}</div>`; }).join('')}` : '<p>No evaluation checkpoint saved.</p>' },
    { title: 'Format and deliver', done: !!record.reply_text || !!record.reply_id, body: `<p>${record.status === 'preview' ? 'Saved as a preview. No public post was made.' : record.reply_id ? `Reply recorded: ${escape(record.reply_id)}` : record.status === 'uncertain' ? 'Delivery is uncertain. Requires manual review; the bot will not blindly repost.' : 'No confirmed public reply recorded.'}</p>${record.next_attempt && ['queued', 'retry'].includes(record.status) ? `<p class="footnote">Next attempt: ${escape(date(record.next_attempt))}</p>` : ''}` },
  ];
  $('#inspector').innerHTML = `<div class="panel-heading"><div><p class="eyebrow">REQUEST INSPECTOR</p><h2>The path to a reply</h2></div>${badge(record.status)}</div><div class="detail-summary"><p class="detail-question">${escape(question)}</p>${record.reply_text ? `<div class="reply"><span class="reply-label">${record.status === 'preview' ? 'PRIVATE PREVIEW' : 'SAVED REPLY TEXT'}</span>${escape(record.reply_text)}</div>` : ''}${record.failure ? `<div class="error">${escape(record.failure)}</div>` : ''}<p class="detail-meta">${escape(record.id)}<br>Requester ${escape(record.requester)} · Created ${escape(date(record.created_at))} · ${Number(record.attempts)} queue attempts</p></div><div class="trace"><p class="trace-heading">SAVED CHECKPOINTS</p>${steps.map((step, i) => `<section class="step ${step.done ? '' : 'waiting'}"><span class="step-number">${step.done ? '✓' : i + 1}</span><h3>${step.title}</h3>${step.body}</section>`).join('')}</div><div class="technical"><details><summary>Request spending · ${money(total)} committed</summary><table class="spend-table"><thead><tr><th>Stage</th><th>Accounting</th><th>USD</th></tr></thead><tbody>${spend.map(row => `<tr><td>${escape(row.stage)}</td><td>${row.actual === null ? 'Reserved' : 'Reconciled'}</td><td>${money(row.actual ?? row.reserved)}</td></tr>`).join('')}</tbody></table><p class="footnote">Excludes monthly hosting allocation and spending not attached to this request.</p></details><details><summary>Raw evidence & model checkpoints</summary><pre>${raw}</pre></details></div>`;
}
async function selectRequest(id) {
  state.selected = id;
  const source = state.source;
  const generation = ++state.detailGeneration;
  document.querySelectorAll('[data-request]').forEach(button => { const selected = button.dataset.request === id; button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected)); });
  $('#inspector').innerHTML = placeholder('Loading request checkpoints…');
  try {
    const detail = await api(`/api/requests/${encodeURIComponent(id)}?source=${source}`);
    if (generation === state.detailGeneration && source === state.source) renderDetail(detail);
  } catch (error) { if (generation === state.detailGeneration) $('#inspector').innerHTML = `<div class="error" role="alert">${escape(error.message)}</div>`; }
}
async function refresh() {
  const generation = ++state.generation;
  state.loading = true;
  $('#refresh').disabled = true;
  $('#updated').textContent = 'Reading data…';
  $('#error').hidden = true;
  const params = new URLSearchParams({ source: state.source, page: state.page, q: state.q, status: state.status });
  const [overview, requests] = await Promise.allSettled([api(`/api/overview?source=${state.source}`), api(`/api/requests?${params}`)]);
  if (generation !== state.generation) return;
  if (overview.status === 'fulfilled') renderOverview(overview.value);
  else { showError(overview.reason); $('#updated').textContent = 'Refresh failed · data may be stale'; }
  if (requests.status === 'fulfilled') {
    renderRows(requests.value);
    if (state.selected) await selectRequest(state.selected);
    else if (state.source === 'preview' && requests.value.rows.length) await selectRequest(requests.value.rows[0].id);
  } else { showError(requests.reason); $('#requests').innerHTML = placeholder('Requests unavailable. Refresh to try again.'); $('#previous').disabled = $('#next').disabled = true; }
  if (generation !== state.generation) return;
  state.loading = false;
  $('#refresh').disabled = false;
}
function switchSource(source) {
  state.source = source; state.page = 0; state.selected = null; state.q = ''; state.status = 'all'; state.detailGeneration++;
  $('#search').value = ''; $('#status').value = 'all';
  document.querySelectorAll('[data-source]').forEach(button => { button.classList.toggle('active', button.dataset.source === source); button.setAttribute('aria-pressed', String(button.dataset.source === source)); });
  $('#source-banner').innerHTML = source === 'production' ? '<strong>PRODUCTION</strong><span>Live deployed D1 records. The dashboard never posts or changes state.</span>' : '<strong>PRIVATE TESTS</strong><span>Real model calls, fixture X conversations. Separate local spending ledger.</span>';
  $('#metrics').innerHTML = ['Requests recorded', 'Needs attention', 'Committed this month', 'Budget remaining'].map(label => metric(label, '—', 'Loading…')).join('');
  for (const id of ['spending', 'system', 'connection']) $(`#${id}`).innerHTML = '<p class="muted">Loading…</p>';
  $('#requests').innerHTML = placeholder('Loading requests…'); $('#inspector').innerHTML = placeholder('Select a request to inspect its journey.'); $('#request-count').textContent = ''; $('#page-label').textContent = ''; $('#links').innerHTML = '';
  $('#previous').disabled = $('#next').disabled = true;
  refresh();
}
document.querySelectorAll('[data-source]').forEach(button => button.addEventListener('click', () => switchSource(button.dataset.source)));
$('#refresh').addEventListener('click', refresh);
$('#filters').addEventListener('submit', event => { event.preventDefault(); state.q = $('#search').value.trim(); state.status = $('#status').value; state.page = 0; refresh(); });
$('#status').addEventListener('change', () => $('#filters').requestSubmit());
$('#previous').addEventListener('click', () => { state.page = Math.max(0, state.page - 1); refresh(); });
$('#next').addEventListener('click', () => { state.page++; refresh(); });
setInterval(() => { if ($('#auto').checked && !state.loading && !document.hidden) refresh(); }, 30000);
switchSource('production');
