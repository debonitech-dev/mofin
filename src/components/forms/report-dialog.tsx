'use client';

import { FileText } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogCloseIcon,
  DialogHeader,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export interface ReportOption {
  id: string;
  name: string;
}

const SELECT_CLASS =
  'h-8 w-full rounded-xl border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

/** Mesmo limite do servidor (`REPORT_MAX_MONTHS`): até 12 meses por relatório. */
function exceedsTwelveMonths(from: string, to: string): boolean {
  const [y, m, d] = from.split('-').map(Number) as [number, number, number];
  const limit = new Date(Date.UTC(y, m - 1 + 12, d - 1)).toISOString().slice(0, 10);
  return to > limit;
}

/**
 * "Gerar relatório" (PDF) da carteira ativa. Formulário GET nativo para
 * `/api/relatorios/pdf`: a resposta vem como anexo, então o navegador (ou o
 * PWA) baixa o arquivo sem sair da tela.
 */
export function ReportDialog({
  accounts,
  categories,
  defaultFrom,
  defaultTo,
}: {
  accounts: ReportOption[];
  categories: ReportOption[];
  defaultFrom: string;
  defaultTo: string;
}) {
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState('mes-atual');
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (period === 'personalizado') {
      const form = new FormData(event.currentTarget);
      const from = String(form.get('de') ?? '');
      const to = String(form.get('ate') ?? '');
      const message = !from || !to
        ? 'Informe as duas datas.'
        : from > to
          ? 'A data inicial deve ser anterior à final.'
          : exceedsTwelveMonths(from, to)
            ? 'O período máximo é de 12 meses.'
            : null;
      if (message) {
        event.preventDefault();
        setError(message);
        return;
      }
    }
    setError(null);
    // Fecha só depois do envio nativo: desmontar o form antes cancela o download.
    setTimeout(() => setOpen(false), 0);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button size="sm" variant="outline" data-testid="gerar-relatorio" />}>
        <FileText aria-hidden="true" />
        Gerar relatório
      </DialogTrigger>
      <DialogPopup aria-label="Gerar relatório">
        <DialogHeader>
          <DialogTitle>Gerar relatório (PDF)</DialogTitle>
          <DialogCloseIcon />
        </DialogHeader>
        <form method="get" action="/api/relatorios/pdf" onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="report-periodo">Período</Label>
            <select
              id="report-periodo"
              name="periodo"
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className={SELECT_CLASS}
            >
              <option value="mes-atual">Mês atual</option>
              <option value="mes-anterior">Mês anterior</option>
              <option value="personalizado">Intervalo personalizado</option>
            </select>
          </div>

          {period === 'personalizado' ? (
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <Label htmlFor="report-de">De</Label>
                <Input id="report-de" name="de" type="date" defaultValue={defaultFrom} required />
              </div>
              <div className="space-y-1">
                <Label htmlFor="report-ate">Até</Label>
                <Input id="report-ate" name="ate" type="date" defaultValue={defaultTo} required />
              </div>
              <p className="col-span-2 text-xs text-muted-foreground">Até 12 meses por relatório.</p>
            </div>
          ) : null}

          <div className="space-y-1">
            <Label htmlFor="report-conta">Conta (opcional)</Label>
            <select id="report-conta" name="conta" defaultValue="" className={SELECT_CLASS}>
              <option value="">Todas as contas</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="report-categoria">Categoria (opcional)</Label>
            <select id="report-categoria" name="categoria" defaultValue="" className={SELECT_CLASS}>
              <option value="">Todas as categorias</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}

          <Button type="submit" className="w-full">
            Baixar PDF
          </Button>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
