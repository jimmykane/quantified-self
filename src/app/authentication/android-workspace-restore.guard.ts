import { DOCUMENT } from '@angular/common';
import { inject } from '@angular/core';
import { type CanActivateFn, RedirectCommand, Router } from '@angular/router';
import { isAndroidWebView, readAndroidWorkspaceLaunch } from '../helpers/android-webview.helper';
import { ShellNavigationEffectsService } from '../services/shell-navigation-effects.service';
import { AppAuthService } from './app.auth.service';

// Runs after the Dashboard's existing auth and onboarding checks and before its list reads.
export const androidWorkspaceRestoreGuard: CanActivateFn = async (_route, state) => {
  if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE)) return true;
  const window = inject(DOCUMENT).defaultView;

  if (!window || !isAndroidWebView(window) || state.url !== '/dashboard') return true;
  const router = inject(Router);
  const navigation = router.currentNavigation();

  if (router.lastSuccessfulNavigation || navigation?.initialUrl.toString() !== '/dashboard') return true;

  const auth = inject(AppAuthService);
  const shell = inject(ShellNavigationEffectsService);
  const account = auth.currentUser;

  if (!account) return true;

  try {
    const user = await auth.getUser();

    if (user?.uid !== account.uid || auth.currentUser !== account) return true;
    const launch = await readAndroidWorkspaceLaunch(window);

    if (router.currentNavigation()?.id !== navigation.id || auth.currentUser !== account) return true;

    return shell.prepareWorkspaceRestore(launch, account.uid);
  } catch {
    // Workspace resume is optional; the normal guarded Dashboard remains usable.
    return true;
  }
};

// Recheck only our in-memory redirect; ordinary URL visits retain their existing policy.
export const androidWorkspaceRestoreTargetGuard: CanActivateFn = () => {
  if ((typeof QS_DISABLE_ANDROID_WORKSPACE !== 'undefined' && QS_DISABLE_ANDROID_WORKSPACE) || !isAndroidWebView(inject(DOCUMENT).defaultView)) return true;
  const router = inject(Router);
  const info = router.currentNavigation()?.extras.info;

  if (!info) return true;
  const auth = inject(AppAuthService);

  return inject(ShellNavigationEffectsService).mayActivateWorkspace(info, auth.currentUser?.uid)
    || new RedirectCommand(router.parseUrl('/dashboard'), { replaceUrl: true });
};
