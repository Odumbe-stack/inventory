import React, { useCallback, useEffect, useState } from 'react';
import { Clock, DollarSign } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/ui/Toast';
import { Modal } from '../components/ui/Modal';
import { formatDateTime, formatMoney } from '../utils/formatters';
import type { CashierShift } from '../types/hims';

export function ShiftsView() {
  const { activeTenant, activeBranchId, branches, apiFetch, refreshSession } = useAuth();
  const { showToast } = useToast();

  const [shifts, setShifts] = useState<CashierShift[]>([]);
  const [loading, setLoading] = useState(true);
  const [openingFloat, setOpeningFloat] = useState('5000.00');
  const [submitting, setSubmitting] = useState(false);

  const [closingShift, setClosingShift] = useState<CashierShift | null>(null);
  const [countedCash, setCountedCash] = useState('');
  const [varianceNotes, setVarianceNotes] = useState('');

  const [paidOutShift, setPaidOutShift] = useState<CashierShift | null>(null);
  const [paidOutAmount, setPaidOutAmount] = useState('');
  const [paidOutReason, setPaidOutReason] = useState('');

  const loadShifts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ data: CashierShift[] }>('/shifts');
      setShifts(res.data);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to load shifts.', 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, showToast]);

  useEffect(() => {
    loadShifts();
  }, [loadShifts]);

  const currency = activeTenant?.currency || 'KES';
  const tz = activeTenant?.timezone || 'Africa/Nairobi';
  const hasMultipleBranches = branches.length > 1;
  const activeBranch = branches.find((b) => b.id === activeBranchId);
  const openShiftForBranch = shifts.find(
    (s) => s.branchId === activeBranchId && s.status === 'open'
  );

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiFetch('/shifts/open', {
        method: 'POST',
        body: JSON.stringify({ branchId: activeBranchId, openingFloat }),
      });
      showToast('Cashier shift opened.');
      await Promise.all([loadShifts(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to open shift.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closingShift) return;
    setSubmitting(true);
    try {
      await apiFetch(`/shifts/${closingShift.id}/close`, {
        method: 'POST',
        body: JSON.stringify({ countedCash, varianceNotes }),
      });
      showToast('Shift closed and cash variance recorded.');
      setClosingShift(null);
      setCountedCash('');
      setVarianceNotes('');
      await Promise.all([loadShifts(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to close shift.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePaidOut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paidOutShift) return;
    setSubmitting(true);
    try {
      await apiFetch(`/shifts/${paidOutShift.id}/paid-out`, {
        method: 'POST',
        body: JSON.stringify({ amount: paidOutAmount, reason: paidOutReason }),
      });
      showToast('Drawer paid-out recorded.');
      setPaidOutShift(null);
      setPaidOutAmount('');
      setPaidOutReason('');
      await Promise.all([loadShifts(), refreshSession()]);
    } catch (err: unknown) {
      showToast((err as Error)?.message || 'Failed to record paid-out.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Active Branch Shift Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="font-display font-semibold text-base text-slate-900">
              {hasMultipleBranches
                ? `Active Branch Cash Drawer — ${activeBranch?.name} (${activeBranch?.code})`
                : `Cashier Shift Drawer — ${activeTenant?.name || activeBranch?.name}`}
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Track opening float, cash sales, cash refunds, drawer paid-outs, and closing variance.
            </p>
          </div>
          {!openShiftForBranch && (
            <form onSubmit={handleOpenShift} className="flex items-center gap-2">
              <input
                type="number"
                step="0.01"
                min="0"
                value={openingFloat}
                onChange={(e) => setOpeningFloat(e.target.value)}
                placeholder="Opening Float"
                className="w-36 bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-xs font-mono"
              />
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 rounded-lg"
              >
                <Clock className="w-3.5 h-3.5" />
                Open Shift
              </button>
            </form>
          )}
        </div>

        {openShiftForBranch && (
          <div className="mt-5 pt-5 border-t border-slate-200">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
              <div>
                <div className="text-xs text-slate-500">Opening Float</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {formatMoney(openShiftForBranch.openingFloat, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Cash Sales</div>
                <div className="mt-1 font-mono text-sm font-semibold text-emerald-700">
                  +{formatMoney(openShiftForBranch.cashSalesTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Cash Refunds</div>
                <div className="mt-1 font-mono text-sm font-semibold text-red-700">
                  -{formatMoney(openShiftForBranch.cashRefundsTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Paid-Outs</div>
                <div className="mt-1 font-mono text-sm font-semibold text-amber-700">
                  -{formatMoney(openShiftForBranch.paidOutsTotal, currency)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Expected Drawer Cash</div>
                <div className="mt-1 font-mono text-base font-bold text-slate-900">
                  {formatMoney(openShiftForBranch.expectedCash, currency)}
                </div>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setPaidOutShift(openShiftForBranch)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                <DollarSign className="w-3.5 h-3.5" />
                Record Paid-Out
              </button>
              <button
                type="button"
                onClick={() => {
                  setClosingShift(openShiftForBranch);
                  setCountedCash(openShiftForBranch.expectedCash);
                }}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg"
              >
                Close Shift &amp; Reconcile
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Shift History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display font-semibold text-sm text-slate-900">Shift Cash Control History</h3>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading shifts...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <th className="px-4 py-3 font-medium">Opened</th>
                  <th className="px-4 py-3 font-medium">
                    {hasMultipleBranches ? 'Branch / Cashier' : 'Cashier'}
                  </th>
                  <th className="px-4 py-3 font-medium text-right">Float</th>
                  <th className="px-4 py-3 font-medium text-right">Cash Sales</th>
                  <th className="px-4 py-3 font-medium text-right">Expected</th>
                  <th className="px-4 py-3 font-medium text-right">Counted</th>
                  <th className="px-4 py-3 font-medium text-right">Variance</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shifts.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono text-slate-600 whitespace-nowrap">
                      {formatDateTime(s.openedAt, tz)}
                    </td>
                    <td className="px-4 py-3">
                      {hasMultipleBranches && (
                        <div className="font-medium text-slate-900">{s.branchCode} — {s.branchName}</div>
                      )}
                      <div className={hasMultipleBranches ? 'text-slate-500' : 'font-medium text-slate-900'}>
                        {s.cashierName || s.cashierEmail}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(s.openingFloat, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono">{formatMoney(s.cashSalesTotal, currency)}</td>
                    <td className="px-4 py-3 text-right font-mono font-semibold">
                      {formatMoney(s.expectedCash, currency)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {s.countedCash !== null ? formatMoney(s.countedCash, currency) : '-'}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-mono font-semibold ${
                        Number(s.variance || 0) < 0
                          ? 'text-red-700'
                          : Number(s.variance || 0) > 0
                            ? 'text-amber-700'
                            : 'text-slate-700'
                      }`}
                    >
                      {s.variance !== null ? formatMoney(s.variance, currency) : '-'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-medium capitalize ${
                          s.status === 'open' ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {s.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Close Shift Modal */}
      <Modal
        open={Boolean(closingShift)}
        onClose={() => setClosingShift(null)}
        title="Close Cashier Shift"
        subtitle="Enter physical counted cash and explain any variance."
      >
        {closingShift && (
          <form onSubmit={handleCloseShift} className="space-y-4">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs flex justify-between">
              <span className="text-slate-600">Expected Drawer Cash</span>
              <span className="font-mono font-bold text-slate-900">
                {formatMoney(closingShift.expectedCash, currency)}
              </span>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Physical Counted Cash ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Variance Explanation / Notes
              </label>
              <textarea
                rows={3}
                value={varianceNotes}
                onChange={(e) => setVarianceNotes(e.target.value)}
                placeholder="Explain any overage or shortage..."
                className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setClosingShift(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
              >
                Confirm Shift Close
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Paid-Out Modal */}
      <Modal
        open={Boolean(paidOutShift)}
        onClose={() => setPaidOutShift(null)}
        title="Record Drawer Paid-Out"
        subtitle="Log petty cash paid out from the active drawer."
      >
        <form onSubmit={handlePaidOut} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Amount ({currency})</label>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              value={paidOutAmount}
              onChange={(e) => setPaidOutAmount(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Mandatory Reason</label>
            <input
              type="text"
              required
              value={paidOutReason}
              onChange={(e) => setPaidOutReason(e.target.value)}
              placeholder="e.g., Boda boda delivery dispatch fee"
              className="w-full border border-slate-300 rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setPaidOutShift(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 rounded-lg hover:bg-teal-800"
            >
              Save Paid-Out
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
