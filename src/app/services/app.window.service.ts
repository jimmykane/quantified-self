import { Injectable } from '@angular/core';
import { isAndroidBeta } from '../../environments/android-beta-profile';
import { environment } from '../../environments/environment';


@Injectable({
  providedIn: 'root',
})
export class AppWindowService {

  get windowRef() {
    return window
  }

  get currentDomain() {
    // Share links and hosted callbacks must resolve outside the packaged WebView.
    return isAndroidBeta ? new URL(environment.appUrl).origin : this.windowRef.location.origin;
  }

}
