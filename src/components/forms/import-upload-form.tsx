'use client';

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  createImportBatchAction,
  deleteImportPresetAction,
  type CreateImportState,
} from '@/server/actions/imports';
import type { CsvImportPreset } from '@/server/dal/importPresets';

export type ImportAccountOption = { id: string; name: string; presets: CsvImportPreset[] };

type Mode = 'single' | 'split';

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const initialState: CreateImportState = { status: 'idle' };

const selectClass =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

/** Upload CSV/OFX + seleção de conta + mapeamento de colunas (T3.1, §5.3/§5.5). */
export function ImportUploadForm({ accounts }: { accounts: ImportAccountOption[] }) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(createImportBatchAction, initialState);

  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('single');
  const [dateColumn, setDateColumn] = useState('');
  const [descriptionColumn, setDescriptionColumn] = useState('');
  const [amountColumn, setAmountColumn] = useState('');
  const [debitColumn, setDebitColumn] = useState('');
  const [creditColumn, setCreditColumn] = useState('');
  const [invertAmountSign, setInvertAmountSign] = useState(false);
  const [presetName, setPresetName] = useState('');

  const account = accounts.find((a) => a.id === accountId);
  const format: 'csv' | 'ofx' | null = file
    ? file.name.toLowerCase().endsWith('.ofx')
      ? 'ofx'
      : 'csv'
    : null;

  useEffect(() => {
    if (state.status === 'ok') {
      router.push(`/importar/${state.batchId}`);
    }
  }, [state, router]);

  function resetMapping() {
    setHeaders([]);
    setDateColumn('');
    setDescriptionColumn('');
    setAmountColumn('');
    setDebitColumn('');
    setCreditColumn('');
    setInvertAmountSign(false);
  }

  async function handleFile(selected: File | null) {
    setFile(selected);
    setFileError(null);
    resetMapping();
    if (!selected) return;
    if (selected.size > MAX_FILE_BYTES) {
      setFileError('Arquivo maior que 2 MB. Divida o extrato em arquivos menores (ex.: por mês).');
      setFile(null);
      return;
    }
    if (selected.name.toLowerCase().endsWith('.csv')) {
      const text = await selected.text();
      const headerLine = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? '';
      const delimiter =
        (headerLine.match(/;/g)?.length ?? 0) >= (headerLine.match(/,/g)?.length ?? 0) ? ';' : ',';
      setHeaders(headerLine.split(delimiter).map((h) => h.trim().replace(/^"|"$/g, '')));
    }
  }

  function applyPreset(preset: CsvImportPreset) {
    setMode(preset.debitColumn ? 'split' : 'single');
    setDateColumn(preset.dateColumn);
    setDescriptionColumn(preset.descriptionColumn);
    setAmountColumn(preset.amountColumn ?? '');
    setDebitColumn(preset.debitColumn ?? '');
    setCreditColumn(preset.creditColumn ?? '');
    setInvertAmountSign(Boolean(preset.invertAmountSign));
  }

  async function removePreset(name: string) {
    const result = await deleteImportPresetAction(accountId, name);
    if (result.ok) {
      toast.success('Preset removido.');
      router.refresh();
    } else {
      toast.error(result.message ?? 'Não foi possível remover o preset.');
    }
  }

  const mapping = useMemo(
    () => ({
      dateColumn,
      descriptionColumn,
      mode,
      amountColumn: mode === 'single' ? amountColumn : undefined,
      debitColumn: mode === 'split' ? debitColumn : undefined,
      creditColumn: mode === 'split' ? creditColumn : undefined,
      invertAmountSign,
    }),
    [dateColumn, descriptionColumn, mode, amountColumn, debitColumn, creditColumn, invertAmountSign],
  );

  const mappingComplete =
    format !== 'csv' ||
    (Boolean(dateColumn) &&
      Boolean(descriptionColumn) &&
      (mode === 'single' ? Boolean(amountColumn) : Boolean(debitColumn && creditColumn)));

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="format" value={format ?? ''} />
      {format === 'csv' ? <input type="hidden" name="mapping" value={JSON.stringify(mapping)} /> : null}

      <div className="space-y-1">
        <Label htmlFor="accountId">Conta de destino</Label>
        <select
          id="accountId"
          name="accountId"
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
          className={selectClass}
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="file">Arquivo (CSV ou OFX, até 2 MB)</Label>
        <input
          id="file"
          name="file"
          type="file"
          accept=".csv,.ofx,text/csv"
          required
          onChange={(e) => void handleFile(e.target.files?.[0] ?? null)}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-accent file:px-3 file:py-1.5 file:text-sm file:font-medium"
        />
        {fileError ? (
          <p role="alert" className="text-sm text-destructive">
            {fileError}
          </p>
        ) : null}
      </div>

      {format === 'csv' && headers.length > 0 ? (
        <div className="space-y-3 rounded-xl border border-border p-3">
          <p className="text-sm font-medium">Mapeamento de colunas</p>

          {account && account.presets.length > 0 ? (
            <div className="space-y-1">
              <Label htmlFor="preset">Preset salvo</Label>
              <select
                id="preset"
                defaultValue=""
                onChange={(e) => {
                  const preset = account.presets.find((p) => p.name === e.target.value);
                  if (preset) applyPreset(preset);
                }}
                className={selectClass}
              >
                <option value="">Selecione…</option>
                {account.presets.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
              <ul className="space-y-1 pt-1">
                {account.presets.map((p) => (
                  <li key={p.name} className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>{p.name}</span>
                    <button type="button" className="underline" onClick={() => void removePreset(p.name)}>
                      Remover
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2">
            <ColumnSelect label="Data" headers={headers} value={dateColumn} onChange={setDateColumn} />
            <ColumnSelect
              label="Descrição"
              headers={headers}
              value={descriptionColumn}
              onChange={setDescriptionColumn}
            />
          </div>

          <div className="flex gap-3 text-sm">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={mode === 'single'} onChange={() => setMode('single')} />
              Valor único
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={mode === 'split'} onChange={() => setMode('split')} />
              Débito/crédito
            </label>
          </div>

          {mode === 'single' ? (
            <ColumnSelect label="Valor" headers={headers} value={amountColumn} onChange={setAmountColumn} />
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <ColumnSelect label="Débito" headers={headers} value={debitColumn} onChange={setDebitColumn} />
              <ColumnSelect label="Crédito" headers={headers} value={creditColumn} onChange={setCreditColumn} />
            </div>
          )}

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={invertAmountSign}
              onChange={(e) => setInvertAmountSign(e.target.checked)}
            />
            Valores positivos são despesas (fatura de cartão)
          </label>

          <div className="space-y-1">
            <Label htmlFor="presetName">Salvar como preset (opcional)</Label>
            <Input
              id="presetName"
              name="presetName"
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              placeholder="Ex.: Nubank"
              maxLength={60}
            />
          </div>
        </div>
      ) : null}

      {state.status === 'error' ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      <Button type="submit" disabled={pending || !file || !accountId || !mappingComplete} className="w-full">
        {pending ? 'Enviando…' : 'Enviar e revisar'}
      </Button>
    </form>
  );
}

function ColumnSelect({
  label,
  headers,
  value,
  onChange,
}: {
  label: string;
  headers: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>
        <option value="">Selecione…</option>
        {headers.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
    </div>
  );
}
