import fs from 'fs';
import path from 'path';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth, type Auth } from 'firebase-admin/auth';

function resolveFirebaseProjectId(): string {
  const envProjectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    ''
  ).trim();
  if (envProjectId) return envProjectId;

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('Firebase projectId is missing. Set FIREBASE_PROJECT_ID or configure Supabase Auth env vars.');
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
  if (!raw.projectId) {
    throw new Error('Firebase projectId is missing. Set FIREBASE_PROJECT_ID or provide firebase-applet-config.json.');
  }
  return raw.projectId;
}

export function getFirebaseAdminAuth(): Auth {
  if (!getApps().length) {
    initializeApp({
      projectId: resolveFirebaseProjectId(),
    });
  }
  return getAuth();
}
