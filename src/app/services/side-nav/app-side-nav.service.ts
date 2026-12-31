import { Injectable } from '@angular/core';
import { MatSidenav } from '@angular/material/sidenav';

@Injectable({
  providedIn: 'root',
})
export class AppSideNavService {

  private sidenav: MatSidenav | undefined;


  public setSidenav(sidenav: MatSidenav | undefined) {
    this.sidenav = sidenav;
  }

  public open() {
    return this.sidenav?.open();
  }


  public close() {
    return this.sidenav?.close();
  }

  closeIfOpen(): boolean {
    if (!this.sidenav?.opened) return false;
    void this.sidenav.close();

    return true;
  }

  public toggle(): void {
    this.sidenav?.toggle();
  }
}
