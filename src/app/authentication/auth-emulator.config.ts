import { connectAuthEmulator } from 'app/firebase/auth';
import type { FirebaseAuthType } from 'app/firebase/auth';
import { environment } from '../../environments/environment';
import { isolatedEmulatorsFor } from '../firebase/local-emulator-profile';

export function maybeConnectAuthEmulator(auth: FirebaseAuthType): FirebaseAuthType {
  if (!environment.useAuthEmulator) {
    return auth;
  }

  const isolated = isolatedEmulatorsFor(environment.firebase?.projectId);
  const url = isolated ? `http://127.0.0.1:${isolated.auth}` : 'http://localhost:9099';
  connectAuthEmulator(auth, url, { disableWarnings: true });

  return auth;
}
