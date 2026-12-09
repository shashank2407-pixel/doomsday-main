import React, { useEffect, useRef, useState } from 'react';
import { TransformWrapper, TransformComponent } from 'react-zoom-pan-pinch';
import { CheckCircle2, Lock, RotateCcw, Search, ShieldAlert, ShieldCheck, ZoomIn, ZoomOut } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { ConfirmModal } from '../../components/ConfirmModal';

export const Round3ForensicsLab: React.FC<{ round: any }> = () => {
  const [dossiers, setDossiers] = useState<any[]>([]);
  const [images, setImages] = useState<any[]>([]);
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [submission, setSubmission] = useState<any>(null);
  const [activeDossierId, setActiveDossierId] = useState<string>('');
  const [selectedImageId, setSelectedImageId] = useState<string>('');
  const [savingMsg, setSavingMsg] = useState('');
  const [locking, setLocking] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [error, setError] = useState('');
  const pendingLockKeyRef = useRef<string>('');

  useEffect(() => {
    void apiRequest<{ submission: any; dossiers: any[]; images: any[]; answers: any[] }>('/round3/dossiers')
      .then((res) => {
        setSubmission(res.submission);
        setDossiers(res.dossiers);
        setImages(res.images);
        if (res.dossiers.length > 0) setActiveDossierId(res.dossiers[0].id);
        if (res.images.length > 0) setSelectedImageId(res.images[0].id);
        const map: Record<string, any> = {};
        for (const a of res.answers) map[a.image_id] = a;
        setAnswers(map);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load dossiers.'));
  }, []);

  const currentImg = images.find((img) => img.id === selectedImageId);
  const currentAnswer = answers[selectedImageId] ?? {
    selected_classification: '',
    selected_category: '',
    anomaly_description: '',
    contradiction_explanation: '',
  };
  const isLocked = submission?.status === 'LOCKED';

  const saveDraft = async (imageId: string, updated: any) => {
    setAnswers((prev) => ({ ...prev, [imageId]: updated }));
    if (isLocked || !updated.selected_classification) return;
    setSavingMsg('Saving draft...');
    try {
      await apiRequest(`/round3/drafts/${imageId}`, {
        method: 'PUT',
        body: JSON.stringify({
          selectedClassification: updated.selected_classification,
          selectedCategory: updated.selected_category || undefined,
          anomalyDescription: updated.anomaly_description || undefined,
          contradictionExplanation: updated.contradiction_explanation || undefined,
        }),
      });
      setSavingMsg('Draft saved');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Draft save failed.');
      setSavingMsg('');
    }
  };

  const executePermanentLock = async () => {
    if (locking || isLocked) return;
    setError('');
    setLocking(true);
    if (!pendingLockKeyRef.current) pendingLockKeyRef.current = crypto.randomUUID();
    try {
      for (const [imgId, ans] of Object.entries(answers)) {
        if (ans?.selected_classification) {
          await apiRequest(`/round3/drafts/${imgId}`, {
            method: 'PUT',
            body: JSON.stringify({
              selectedClassification: ans.selected_classification,
              selectedCategory: ans.selected_category || undefined,
              anomalyDescription: ans.anomaly_description || undefined,
              contradictionExplanation: ans.contradiction_explanation || undefined,
            }),
          });
        }
      }
      const receipt = await apiRequest('/round3/lock', {
        method: 'POST',
        idempotencyKey: pendingLockKeyRef.current,
      });
      setSubmission({ status: 'LOCKED', locked_at: receipt.lockedAt, payload_sha256: receipt.sha256 });
      setConfirmOpen(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_LOCKED') {
        const res = await apiRequest<{ submission: any }>('/round3/dossiers').catch(() => null);
        if (res?.submission?.status === 'LOCKED') {
          setSubmission(res.submission);
          setConfirmOpen(false);
          return;
        }
      }
      setError(err instanceof ApiError ? err.message : 'Failed to lock report.');
      setConfirmOpen(false);
    } finally {
      setLocking(false);
    }
  };

  const dossierImages = images.filter((i) => i.dossier_id === activeDossierId);
  const completedCount = images.filter((i) => Boolean(answers[i.id]?.selected_classification)).length;

  return (
    <div className="space-y-4">
      {/* Top Forensics Control Header */}
      <div className="command-surface flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3.5">
        <div className="flex flex-wrap gap-2">
          {dossiers.map((d) => (
            <button
              key={d.id}
              onClick={() => {
                setActiveDossierId(d.id);
                const first = images.find((i) => i.dossier_id === d.id);
                if (first) setSelectedImageId(first.id);
              }}
              className={`rounded-lg border px-3.5 py-2 font-mono text-xs font-bold transition ${
                activeDossierId === d.id
                  ? 'border-multiverse bg-multiverse/20 text-[#EDE9FE]'
                  : 'border-slateborder bg-[#070A14] text-slate-200 hover:border-slate-400'
              }`}
            >
              {d.code}: {d.title} ({d.difficulty_label})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-md border border-slateborder bg-[#070A14] px-2.5 py-1 font-mono text-xs text-slate-200">
            Classified: <strong className="text-white">{completedCount}/{images.length}</strong>
          </span>
          {savingMsg && (
            <span className="rounded-md border border-latveria/40 bg-latveria/10 px-2.5 py-1 font-mono text-xs font-semibold text-[#D1FAE5]">
              {savingMsg}
            </span>
          )}
          {isLocked ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-latveria bg-latveria/20 px-3.5 py-1.5 font-mono text-xs font-bold text-[#ECFDF5]">
              <CheckCircle2 className="h-4 w-4 text-latveria" /> REPORT SEALED
            </span>
          ) : (
            <button
              type="button"
              disabled={locking}
              onClick={() => setConfirmOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-avengergold px-4 py-2 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_20px_rgba(255,194,26,0.25)] transition hover:bg-[#ffd04d] disabled:opacity-50"
            >
              <Lock className="h-3.5 w-3.5" /> {locking ? 'Locking...' : 'Finalize & Lock All'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-crimson bg-crimson/20 px-4 py-2.5 text-sm font-medium text-[#FFE4E6]">
          {error}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        {/* Left Image Inspection Canvas */}
        <div className="command-surface space-y-4 rounded-2xl p-4 sm:p-5 lg:col-span-8">
          <div className="flex flex-wrap gap-2 border-b border-slateborder pb-3">
            {dossierImages.map((img) => {
              const answered = Boolean(answers[img.id]?.selected_classification);
              return (
                <button
                  key={img.id}
                  onClick={() => setSelectedImageId(img.id)}
                  className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-bold transition ${
                    selectedImageId === img.id
                      ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                      : answered
                      ? 'border-latveria/55 bg-latveria/15 text-[#D1FAE5]'
                      : 'border-slateborder bg-[#070A14] text-slate-200 hover:border-slate-400'
                  }`}
                >
                  {img.display_code} {answered ? '• ✓' : ''}
                </button>
              );
            })}
          </div>

          {currentImg ? (
            <TransformWrapper minScale={1} maxScale={4} initialScale={1}>
              {({ zoomIn, zoomOut, resetTransform }) => (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-slate-200">
                      <Search className="h-3.5 w-3.5 text-multiverse" />
                      RECORD <strong className="text-white">{currentImg.display_code}</strong> • Optical Zoom 100%–400%
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        aria-label="Zoom in"
                        onClick={() => zoomIn()}
                        className="rounded-lg border border-slateborder bg-[#070A14] p-2 text-slate-100 transition hover:border-multiverse"
                      >
                        <ZoomIn className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Zoom out"
                        onClick={() => zoomOut()}
                        className="rounded-lg border border-slateborder bg-[#070A14] p-2 text-slate-100 transition hover:border-multiverse"
                      >
                        <ZoomOut className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Reset zoom"
                        onClick={() => resetTransform()}
                        className="rounded-lg border border-slateborder bg-[#070A14] p-2 text-slate-100 transition hover:border-multiverse"
                      >
                        <RotateCcw className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                  <div className="overflow-hidden rounded-xl border border-slateborder bg-black">
                    <TransformComponent wrapperClass="!w-full" contentClass="!w-full flex justify-center">
                      <img
                        src={`/api/v1/media/private/${currentImg.competition_asset_id}`}
                        alt={currentImg.display_code}
                        className="max-h-[460px] object-contain select-none"
                      />
                    </TransformComponent>
                  </div>
                </div>
              )}
            </TransformWrapper>
          ) : (
            <p className="py-16 text-center text-sm text-slate-200">No evidence records configured in this dossier yet.</p>
          )}
        </div>

        {/* Right Forensic Classification & Anomaly Input */}
        <div className="command-surface space-y-5 rounded-2xl p-5 lg:col-span-4">
          <div className="border-b border-slateborder pb-3">
            <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-multiverse">
              MULTIVERSE VERIFICATION
            </p>
            <h3 className="font-display text-xl font-extrabold uppercase tracking-wide text-white">
              Forensic Classification
            </h3>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            {(['AUTHENTIC', 'COMPROMISED'] as const).map((cls) => {
              const selected = currentAnswer.selected_classification === cls;
              return (
                <button
                  key={cls}
                  disabled={isLocked || !currentImg}
                  onClick={() => void saveDraft(selectedImageId, { ...currentAnswer, selected_classification: cls })}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-3 font-mono text-xs font-bold transition disabled:opacity-60 ${
                    selected
                      ? cls === 'AUTHENTIC'
                        ? 'border-latveria bg-latveria/20 text-[#ECFDF5] shadow-[0_0_16px_rgba(39,224,138,0.2)]'
                        : 'border-crimson bg-crimson/25 text-[#FFE4E6] shadow-[0_0_16px_rgba(229,36,59,0.25)]'
                      : 'border-slateborder bg-[#070A14] text-slate-200 hover:border-slate-400'
                  }`}
                >
                  {cls === 'AUTHENTIC' ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
                  {cls}
                </button>
              );
            })}
          </div>

          {!currentAnswer.selected_classification && (
            <p className="rounded-lg border border-slateborder bg-[#070A14] p-3 text-xs leading-relaxed text-slate-200">
              Select <strong className="text-latveria">AUTHENTIC</strong> or <strong className="text-[#FECDD3]">COMPROMISED</strong> to log this record.
            </p>
          )}

          {currentAnswer.selected_classification === 'COMPROMISED' && (
            <div className="space-y-4">
              <div>
                <label className="mb-1.5 block font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                  Anomaly Identification
                </label>
                <textarea
                  rows={3}
                  disabled={isLocked}
                  maxLength={300}
                  value={currentAnswer.anomaly_description ?? ''}
                  onChange={(e) =>
                    setAnswers((p) => ({
                      ...p,
                      [selectedImageId]: { ...currentAnswer, anomaly_description: e.target.value },
                    }))
                  }
                  onBlur={() => void saveDraft(selectedImageId, currentAnswer)}
                  placeholder="Describe exactly what was altered and where in the frame..."
                  className="command-inset w-full rounded-xl p-3 text-sm text-white focus:border-multiverse focus:outline-none disabled:opacity-60"
                />
              </div>

              {currentImg?.requires_explanation && (
                <div>
                  <label className="mb-1.5 block font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                    Contradiction Explanation
                  </label>
                  <textarea
                    rows={3}
                    disabled={isLocked}
                    maxLength={400}
                    value={currentAnswer.contradiction_explanation ?? ''}
                    onChange={(e) =>
                      setAnswers((p) => ({
                        ...p,
                        [selectedImageId]: { ...currentAnswer, contradiction_explanation: e.target.value },
                      }))
                    }
                    onBlur={() => void saveDraft(selectedImageId, currentAnswer)}
                    placeholder="Explain why this violates physics, timeline continuity, or canon..."
                    className="command-inset w-full rounded-xl p-3 text-sm text-white focus:border-multiverse focus:outline-none disabled:opacity-60"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirmOpen}
        tone="gold"
        busy={locking}
        title="Seal Entire Round 3 Report?"
        description="All dossier classifications and forensic notes will be locked permanently for human Judge evaluation."
        confirmLabel="Confirm & Lock Report"
        onConfirm={() => void executePermanentLock()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
