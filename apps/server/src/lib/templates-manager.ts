import { ReasonError } from './error-reasons';
import { getZeroDB } from './server-utils';
import { randomUUID } from 'node:crypto';

/** The longest a template's parts may be, in characters. */
const MAX = { name: 100, subject: 500, body: 50_000 };

type EmailTemplate = {
  id: string;
  userId: string;
  name: string;
  subject: string | null;
  body: string | null;
  to: string[] | null;
  cc: string[] | null;
  bcc: string[] | null;
  createdAt: Date;
  updatedAt: Date;
};

export class TemplatesManager {
  async listTemplates(userId: string) {
    const db = await getZeroDB(userId);
    return await db.listEmailTemplates();
  }

  async createTemplate(
    userId: string,
    payload: {
      id?: string;
      name: string;
      subject?: string | null;
      body?: string | null;
      to?: string[] | null;
      cc?: string[] | null;
      bcc?: string[] | null;
    },
  ) {
    if (payload.name.length > MAX.name) {
      throw new ReasonError('templateNameTooLong', { params: { max: MAX.name } });
    }

    if (payload.subject && payload.subject.length > MAX.subject) {
      throw new ReasonError('templateSubjectTooLong', { params: { max: MAX.subject } });
    }

    if (payload.body && payload.body.length > MAX.body) {
      throw new ReasonError('templateBodyTooLong', { params: { max: MAX.body } });
    }

    const db = await getZeroDB(userId);

    const existingTemplates = (await db.listEmailTemplates()) as EmailTemplate[];
    const nameExists = existingTemplates.some(
      (template: EmailTemplate) => template.name.toLowerCase() === payload.name.toLowerCase(),
    );

    if (nameExists) {
      throw new ReasonError('templateNameTaken', { params: { name: payload.name } });
    }

    const id = payload.id ?? randomUUID();
    const [template] = (await db.createEmailTemplate({
      id,
      name: payload.name,
      subject: payload.subject ?? null,
      body: payload.body ?? null,
      to: payload.to ?? null,
      cc: payload.cc ?? null,
      bcc: payload.bcc ?? null,
    })) as EmailTemplate[];
    return template;
  }

  async deleteTemplate(userId: string, templateId: string) {
    const db = await getZeroDB(userId);
    await db.deleteEmailTemplate(templateId);
    return true;
  }
}
