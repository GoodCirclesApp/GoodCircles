import React, { useEffect, useRef, useState } from 'react';
import { showToast } from '../hooks/toast';
import { csvCell, guessColumns, parseCsv, readCount } from '../utils/csv';
import { ConnectionKey, ImportResult, Inventory, InventoryItem, inventoryService, StockChange } from '../services/inventoryService';

const card = 'bg-white rounded-[2rem] border border-slate-100 p-5 sm:p-8';
const primary = 'bg-black text-white px-5 py-3 rounded-xl text-xs font-bold hover:bg-[#7851A9] transition-colors disabled:opacity-40';
const secondary = 'border border-slate-300 text-slate-700 px-5 py-3 rounded-xl text-xs font-bold hover:border-black transition-colors disabled:opacity-40';
const field = 'px-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-base outline-none focus:border-[#7851A9]';
const h4 = 'text-lg font-bold text-black';

const REASONS: Record<string, string> = {
  HELD: 'Order started', RELEASED: 'Payment not completed, put back', RETURNED: 'Refund put back',
  COUNT: 'You updated the count', IMPORT: 'Spreadsheet', LINK: 'Your other system',
};
const oops = (err: any) => showToast(err?.message || 'That did not save. Please try again.', 'error');

/** One item. Its own component so typing in one row never disturbs another. */
const Row: React.FC<{ item: InventoryItem; onChange: (inv: Inventory) => void }> = ({ item, onChange }) => {
  const [count, setCount] = useState('');
  const [sku, setSku] = useState(item.sku ?? '');
  const [low, setLow] = useState(String(item.lowStockAt));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const save = async (data: Parameters<typeof inventoryService.update>[1], done: string) => {
    setBusy(true);
    try { onChange(await inventoryService.update(item.id, data)); setCount(''); showToast(done, 'success'); }
    catch (err) { oops(err); }
    finally { setBusy(false); }
  };
  const parsed = readCount(count);
  const soldOut = item.trackStock && item.available === 0;
  const low_ = item.trackStock && !soldOut && item.available <= item.lowStockAt;
  return (
    <li className="py-5 border-t border-slate-100 first:border-t-0">
      <div className="flex flex-col md:flex-row md:items-center gap-4">
        <div className="flex-1 min-w-0">
          <p className="font-bold text-black break-words">{item.name}</p>
          <p className="text-sm text-slate-500">{item.sku ? `Code ${item.sku}` : 'No item code'}</p>
        </div>
        <div className="md:w-48">
          {!item.trackStock && <p className="text-sm text-slate-600">Not counted, no limit</p>}
          {item.trackStock && (
            <p className={`text-base font-bold ${soldOut ? 'text-red-700' : low_ ? 'text-[#7a5d20]' : 'text-black'}`}>
              {soldOut ? 'Sold out' : `${item.available} available`}{low_ && ', running low'}
            </p>
          )}
          {item.beingPaidFor > 0 && <p className="text-sm text-slate-500">{item.beingPaidFor} more being paid for now</p>}
        </div>
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (parsed !== null) save({ count: parsed, trackStock: true }, `${item.name} updated`); }}>
          <input
            aria-label={`How many ${item.name} you have`} type="number" min="0" step="1" inputMode="numeric"
            placeholder="Count" value={count} onChange={e => setCount(e.target.value)} className={`${field} w-32`}
          />
          <button type="submit" disabled={busy || parsed === null} className={primary}>Save</button>
        </form>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={secondary}>Options</button>
      </div>
      {open && (
        <div className="mt-4 p-5 bg-slate-50 rounded-2xl flex flex-col sm:flex-row sm:items-end gap-4">
          <label className="text-sm text-slate-600 flex flex-col gap-1">Item code or SKU
            <input value={sku} maxLength={100} onChange={e => setSku(e.target.value)} className={`${field} bg-white`} />
          </label>
          <label className="text-sm text-slate-600 flex flex-col gap-1">Warn me at
            <input type="number" min="0" value={low} onChange={e => setLow(e.target.value)} className={`${field} bg-white w-28`} />
          </label>
          <button type="button" disabled={busy || readCount(low) === null} className={primary}
            onClick={() => save({ sku: sku.trim() || null, lowStockAt: readCount(low)! }, 'Options saved')}>Save options</button>
          {item.trackStock && (
            <button type="button" disabled={busy} className={secondary}
              onClick={() => save({ trackStock: false }, `${item.name} no longer has a limit`)}>Stop counting this item</button>
          )}
        </div>
      )}
    </li>
  );
};

const Upload: React.FC<{ items: InventoryItem[]; onDone: () => void }> = ({ items, onDone }) => {
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<string[][] | null>(null);
  const [cols, setCols] = useState({ sku: -1, name: -1, quantity: -1 });
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = () => { setRows(null); setPreview(null); if (input.current) input.current.value = ''; };

  const payload = () => (rows ?? []).slice(1).map(r => ({
    sku: cols.sku >= 0 ? r[cols.sku] : undefined, name: cols.name >= 0 ? r[cols.name] : undefined, quantity: readCount(r[cols.quantity]),
  }));
  const run = async (apply: boolean) => {
    setBusy(true);
    try {
      const result = await inventoryService.import(payload(), apply);
      if (!apply) { setPreview(result); return; }
      showToast(`${result.matched.length} ${result.matched.length === 1 ? 'count' : 'counts'} updated`, 'success');
      reset(); onDone();
    } catch (err) { oops(err); } finally { setBusy(false); }
  };
  const read = async (file?: File) => {
    if (!file) return;
    if (/\.(xlsx?|numbers|ods)$/i.test(file.name)) { showToast('Please save it as a CSV file first (File, then Save As or Export, then CSV).', 'error'); reset(); return; }
    if (file.size > 2 * 1024 * 1024) { showToast('That file is over 2 MB. Please split it.', 'error'); reset(); return; }
    const parsed = parseCsv(await file.text());
    if (parsed.length < 2) { showToast('That file has no rows to read.', 'error'); reset(); return; }
    setPreview(null); setRows(parsed); setCols(guessColumns(parsed[0]));
  };
  const download = () => {
    const body = [['SKU', 'Name', 'Quantity'], ...items.map(i => [i.sku ?? '', i.name, i.trackStock ? i.available + i.beingPaidFor : ''])];
    const url = URL.createObjectURL(new Blob([body.map(r => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'good-circles-inventory.csv' });
    a.click(); URL.revokeObjectURL(url);
  };
  const pick = (key: 'sku' | 'name' | 'quantity', label: string) => (
    <label className="text-sm text-slate-600 flex flex-col gap-1">{label}
      <select value={cols[key]} onChange={e => { setCols({ ...cols, [key]: Number(e.target.value) }); setPreview(null); }} className={field}>
        <option value={-1}>Not in this file</option>
        {rows![0].map((c, i) => <option key={i} value={i}>{c || `Column ${i + 1}`}</option>)}
      </select>
    </label>
  );
  return (
    <section className={`${card} space-y-5`}>
      <div>
        <h4 className={h4}>Update from a spreadsheet</h4>
        <p className="text-sm text-slate-600 mt-1 max-w-2xl">Export your stock list as a CSV file from Square, Shopify, QuickBooks, Excel or whatever you use, and load it here. You see every change before anything is saved.</p>
      </div>
      <div className="flex flex-wrap gap-3">
        <input ref={input} type="file" accept=".csv,.txt,.tsv,text/csv" aria-label="Stock spreadsheet" className="hidden" onChange={e => read(e.target.files?.[0])} />
        <button type="button" className={primary} onClick={() => input.current?.click()}>Choose a CSV file</button>
        <button type="button" className={secondary} onClick={download}>Download my list</button>
      </div>
      {rows && (
        <div className="p-5 bg-slate-50 rounded-2xl space-y-4">
          <p className="text-sm text-slate-600">{rows.length - 1} rows found. Check these columns are right.</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">{pick('sku', 'Item code')}{pick('name', 'Item name')}{pick('quantity', 'How many you have')}</div>
          <div className="flex gap-3">
            <button type="button" className={primary} disabled={busy || cols.quantity < 0 || (cols.sku < 0 && cols.name < 0)} onClick={() => run(false)}>Check the changes</button>
            <button type="button" className={secondary} onClick={reset}>Cancel</button>
          </div>
        </div>
      )}
      {preview && (
        <div className="space-y-4">
          <p className="font-bold text-black">{preview.matched.length} matched, {preview.problems.length} skipped</p>
          {preview.matched.length > 0 && (
            <ul className="text-sm text-slate-700 space-y-1 max-h-64 overflow-y-auto">
              {preview.matched.map(m => <li key={m.productServiceId}>{m.name}: {m.from === null ? 'not counted' : m.from} → <strong>{m.to}</strong></li>)}
            </ul>
          )}
          {preview.problems.length > 0 && (
            <ul className="text-sm text-[#7a5d20] space-y-1 max-h-64 overflow-y-auto">
              {preview.problems.map(p => <li key={p.row}>Row {p.row + 1}, {p.label}: {p.problem}</li>)}
            </ul>
          )}
          <button type="button" className={primary} disabled={busy || preview.matched.length === 0} onClick={() => run(true)}>Save these counts</button>
        </div>
      )}
    </section>
  );
};

const Connections: React.FC = () => {
  const [keys, setKeys] = useState<ConnectionKey[]>([]);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => inventoryService.keys().then(k => { setKeys(k); setFailed(false); }).catch(() => setFailed(true));
  useEffect(() => { load(); }, []);
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try { const k = await inventoryService.addKey(label); setFresh(k.key); setLabel(''); load(); } catch (err) { oops(err); }
  };
  return (
    <section className={`${card} space-y-5`}>
      <div>
        <h4 className={h4}>Connect another inventory system</h4>
        <p className="text-sm text-slate-600 mt-1 max-w-2xl">
          A connection key lets your other system update these counts by itself and collect what you sold here. Give the key and the
          instructions below to whoever looks after that system. It can only see and change your stock, never your costs, payments or customers.
        </p>
      </div>
      {fresh && (
        <div className="p-5 bg-[#7851A9]/5 border border-[#7851A9]/20 rounded-2xl space-y-3" role="status">
          <p className="text-sm font-bold text-black">Copy this key now. It is shown only once.</p>
          <code className="block text-sm break-all bg-white border border-slate-200 rounded-xl p-4">{fresh}</code>
          <div className="flex gap-3">
            <button type="button" className={primary} onClick={() => navigator.clipboard.writeText(fresh).then(() => showToast('Key copied', 'success')).catch(() => showToast('Please select the key and copy it.', 'info'))}>Copy key</button>
            <button type="button" className={secondary} onClick={() => setFresh(null)}>I have saved it</button>
          </div>
        </div>
      )}
      {failed && <p className="text-sm text-red-700">Your connections could not be loaded. Reload the page to try again.</p>}
      {keys.length > 0 && (
        <ul>
          {keys.map(k => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 py-3 border-t border-slate-100 first:border-t-0">
              <p className="flex-1 min-w-0 text-sm text-slate-700"><strong>{k.label}</strong>, key ending {k.keyHint}. {k.lastUsedAt ? `Last used ${new Date(k.lastUsedAt).toLocaleString()}` : 'Not used yet'}</p>
              {removing === k.id
                ? <button type="button" className="bg-red-700 text-white px-5 py-3 rounded-xl text-xs font-bold" onClick={async () => { try { setKeys(await inventoryService.removeKey(k.id)); setRemoving(null); } catch (err) { oops(err); } }}>Yes, disconnect it</button>
                : <button type="button" className={secondary} onClick={() => setRemoving(k.id)}>Disconnect</button>}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="flex flex-wrap gap-3">
        <input aria-label="Name for this connection" required maxLength={60} placeholder="Name, such as Square" value={label} onChange={e => setLabel(e.target.value)} className={field} />
        <button type="submit" className={primary}>Create a connection key</button>
      </form>
      <details className="text-sm text-slate-700">
        <summary className="font-bold cursor-pointer">Instructions for your other system</summary>
        <div className="mt-4 space-y-4">
          <p>Send the key with every request as <code>Authorization: Bearer YOUR_KEY</code>. Items are matched by item code first, then by exact name.</p>
          <pre className="bg-slate-900 text-slate-100 text-xs rounded-xl p-4 overflow-x-auto whitespace-pre">{`Set counts
POST ${origin}/api/inventory-link/stock
{ "countedAt": "2027-01-04T15:00:00Z",
  "items": [ { "sku": "QUILT-BLUE", "quantity": 4 } ] }

Collect what sold here
GET ${origin}/api/inventory-link/sales?since=2027-01-04T15:00:00Z

Read current counts
GET ${origin}/api/inventory-link/stock`}</pre>
          <p><strong>Important:</strong> collect sales and take them off your own count before sending a new one, or always send <code>countedAt</code>. Otherwise an out-of-date number could put sold items back on sale.</p>
        </div>
      </details>
    </section>
  );
};

export const MerchantInventory: React.FC = () => {
  const [inv, setInv] = useState<Inventory | null>(null);
  const [failed, setFailed] = useState(false);
  const [history, setHistory] = useState<StockChange[] | null>(null);
  const load = () => {
    inventoryService.list().then(d => { setInv(d); setFailed(false); }).catch(() => setFailed(true));
    if (history) inventoryService.history().then(setHistory).catch(() => {});
  };
  useEffect(() => { load(); /* once */ }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const counted = inv?.items.filter(i => i.trackStock) ?? [];
  const soldOut = counted.filter(i => i.available === 0).length;
  const low = counted.filter(i => i.available > 0 && i.available <= i.lowStockAt).length;

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-3xl font-black italic uppercase tracking-tighter">Inventory</h3>
        <p className="text-base text-slate-600 mt-1 max-w-2xl">
          When someone goes to pay, their items are set aside so nobody else can buy them. If they do not pay, the items go back on sale within about 40 minutes.
        </p>
      </div>

      {failed && <p role="alert" className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl p-5">Your stock could not be loaded. This does not mean you have none. Please reload the page.</p>}
      {!inv && !failed && <p className="text-slate-500">Loading your stock…</p>}

      {inv && (
        <>
          {inv.refundsToReturn.length > 0 && (
            <section className={`${card} space-y-3`}>
              <h4 className={h4}>Refunded items</h4>
              <p className="text-sm text-slate-600">Put these back on sale only if you have them again and they are fit to sell.</p>
              {inv.refundsToReturn.map(r => (
                <div key={r.transactionId} className="flex flex-wrap items-center gap-3">
                  <p className="flex-1 text-sm text-slate-700">{r.quantity} × {r.name}, sold {new Date(r.soldAt).toLocaleDateString()}</p>
                  <button type="button" className={secondary} onClick={() => inventoryService.returnToStock(r.transactionId).then(setInv).catch(oops)}>Put back on sale</button>
                </div>
              ))}
            </section>
          )}

          <section className={card}>
            <h4 className={h4}>Your items</h4>
            <p className="text-sm text-slate-600 mt-1 mb-2">
              {soldOut} sold out, {low} running low. Enter everything you have that is not already sold, then Save.
            </p>
            {inv.items.length === 0
              ? <p className="py-8 text-slate-500">You have no products listed yet. Add one under Marketplace Assets.</p>
              : <ul>{inv.items.map(i => <Row key={i.id} item={i} onChange={setInv} />)}</ul>}
          </section>

          <Upload items={inv.items} onDone={load} />
          <Connections />

          <section className={`${card} space-y-4`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h4 className={h4}>Recent changes</h4>
              <button type="button" className={secondary} onClick={() => history ? setHistory(null) : inventoryService.history().then(setHistory).catch(oops)}>{history ? 'Hide' : 'Show'}</button>
            </div>
            {history && (history.length === 0 ? <p className="text-sm text-slate-500">No changes yet.</p> : (
              <ul className="text-sm text-slate-700 divide-y divide-slate-100">
                {history.map(h => (
                  <li key={h.id} className="py-3 flex flex-wrap gap-x-4 gap-y-1">
                    <span className="w-44 text-slate-500">{new Date(h.createdAt).toLocaleString()}</span>
                    <span className="flex-1 min-w-[10rem]"><strong>{h.productService.name}</strong>: {h.note || REASONS[h.reason] || h.reason}</span>
                    <span>{h.change > 0 ? `+${h.change}` : h.change}, leaving {h.balanceAfter}</span>
                  </li>
                ))}
              </ul>
            ))}
          </section>
        </>
      )}
    </div>
  );
};
