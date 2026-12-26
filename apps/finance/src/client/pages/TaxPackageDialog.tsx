import { useEffect, useMemo, useRef, useState } from "react";
import { Download } from "lucide-react";
import { fileSize } from "../../shared/attachments";
import { formatMoney } from "../../shared/money";
import type { TaxProfile } from "../../shared/tax";
import { api } from "../api";
import { useWorkspace } from "../context";
import { dateRangeLabel } from "../report-selection";
import { taxArchive, type TaxPackage } from "../tax-package";
import { Button, ErrorNotice, Loading, Modal, useAsync } from "../ui";

export function TaxPackageDialog({
  profile: { year, asOf, transactionTag: tag },
  onClose,
}: {
  profile: TaxProfile;
  onClose: () => void;
}) {
  const { notify } = useWorkspace();
  const [includeFiles, setIncludeFiles] = useState(true);
  const [progress, setProgress] = useState<string>();
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const {
    data,
    loading,
    error: loadError,
  } = useAsync(
    () =>
      api<TaxPackage>(
        `/taxes/${year}/package?${new URLSearchParams({ asOf, tag })}`,
      ),
    [year, asOf, tag],
  );
  const { transactions, uncategorized, bytes } = useMemo(
    () => ({
      transactions: new Set(data?.entries.map((e) => e.transaction_id)).size,
      uncategorized: data?.entries.filter((e) => !e.category).length,
      bytes: data?.files.reduce((sum, f) => sum + f.size, 0) ?? 0,
    }),
    [data],
  );
  const busy = !!progress;
  const withFiles = includeFiles && !!data?.files.length;
  async function download(records: TaxPackage) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setProgress("Preparing reports…");
    try {
      const { blob, filename } = await taxArchive(
        records,
        includeFiles,
        controller.signal,
        (i) =>
          setProgress(`Preparing attachment ${i} of ${records.files.length}…`),
      );
      if (controller.signal.aborted) return;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      notify("Tax package download started");
      onClose();
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      request.current = null;
      setProgress(undefined);
    }
  }
  return (
    <Modal title="Tax preparation package" onClose={onClose}>
      <div className="form-stack tax-package">
        <div>
          <strong>{dateRangeLabel(year + "-01-01", asOf)}</strong>
          <p className="tax-note">
            One Excel workbook shows profit by period, category totals,
            transactions and tax payments.
          </p>
          {!asOf.endsWith("-12-31") && (
            <p className="notice">
              For a full year of transactions, set Calculate through to December
              31.
            </p>
          )}
        </div>
        {loading && <Loading />}
        {data && (
          <>
            <div>
              <div className="summary-line">
                <span>
                  USD transactions tagged <b>{tag}</b>
                </span>
                <b>{transactions}</b>
              </div>
              <div className="summary-line">
                <span>Net profit</span>
                <b>{formatMoney(data.profit)}</b>
              </div>
              <div className="summary-line">
                <span>All payments assigned to {year}</span>
                <b>{data.payments.length}</b>
              </div>
            </div>
            {!transactions && !data.payments.length && (
              <span role="status">
                No records to download. Check the year, date and tag.
              </span>
            )}
            {!!uncategorized && (
              <span>
                {uncategorized} uncategorized{" "}
                {uncategorized === 1 ? "entry" : "entries"} included.
              </span>
            )}
            {!!data.excludedCurrencies.length && (
              <span>
                Excluded currencies · {data.excludedCurrencies.join(", ")}
              </span>
            )}
            {data.files.length ? (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={includeFiles}
                  disabled={busy}
                  onChange={(e) => setIncludeFiles(e.target.checked)}
                />
                Include receipts and invoices in a ZIP ({data.files.length} ·{" "}
                {fileSize(bytes)})
              </label>
            ) : (
              <span>No receipts or invoices attached.</span>
            )}
            <span className="tax-note">
              {data.payments.some(
                (p) => p.paid_on > asOf || p.paid_on < year + "-01-01",
              ) && "Some payments fall outside this date range. "}
              {includeFiles &&
                !!data.files.length &&
                "Attachments cover the entire transaction, including any excluded splits. "}
              Review the {withFiles ? "ZIP" : "workbook"} before sharing. It
              contains private financial records.
            </span>
          </>
        )}
        <ErrorNotice error={loadError ?? error} />
        {progress && <span role="status">{progress}</span>}
        <div className="form-footer">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            busy={busy}
            disabled={!data || (!transactions && !data.payments.length)}
            onClick={() => data && void download(data)}
          >
            {!busy && <Download size={16} />}{" "}
            {withFiles ? "Download ZIP" : "Download Excel"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
