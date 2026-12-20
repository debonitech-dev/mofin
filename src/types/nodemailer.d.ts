// Declaração mínima do subconjunto de `nodemailer` usado em
// src/server/auth/otp-mailer.ts. O pacote não traz tipos próprios e
// `@types/nodemailer` não está instalado (Onda 0 fixou as dependências;
// nenhuma tarefa roda `npm install` — §8 T0.1).
declare module 'nodemailer' {
  export interface SmtpOptions {
    host?: string;
    port?: number;
    secure?: boolean;
    requireTLS?: boolean;
    auth?: { user?: string; pass?: string };
  }

  export interface MailOptions {
    to: string;
    from: string;
    subject: string;
    text: string;
    html?: string;
  }

  export interface SentMessageInfo {
    accepted?: unknown[];
    rejected?: unknown[];
    pending?: unknown[];
  }

  export interface Transporter {
    sendMail(options: MailOptions): Promise<SentMessageInfo>;
  }

  export function createTransport(options: SmtpOptions | string): Transporter;
}
