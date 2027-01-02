import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatButtonModule } from '@angular/material/button';
import { Router } from '@angular/router';
import { RouterTestingModule } from '@angular/router/testing';
import { describe, expect, it, beforeEach } from 'vitest';
import { publicLayoutRoutes } from '../../app.routing.module';
import { SessionPresentationService } from '../../services/session-presentation.service';
import { PublicFooterComponent } from '../public-footer/public-footer.component';
import { PublicLayoutComponent } from './public-layout.component';

@Component({ template: '' })
class PageStub {}

describe('PublicLayoutComponent', () => {
  let fixture: ComponentFixture<PublicLayoutComponent>;
  const state = signal('checking');
  const paths = ['help', 'releases', 'tools/compare', 'tools/compare/saved', 'policies', 'privacy', 'terms', 'press'];

  beforeEach(async () => {
    state.set('checking');

    const routes = publicLayoutRoutes.filter(route => paths.includes(route.path ?? ''))
      .map(({ path, data }) => ({ path, data, component: PageStub }));

    await TestBed.configureTestingModule({
      declarations: [PublicLayoutComponent, PublicFooterComponent],
      imports: [MatButtonModule, RouterTestingModule.withRoutes(routes)],
      providers: [{ provide: SessionPresentationService, useValue: { state } }],
    }).compileComponents();

    fixture = TestBed.createComponent(PublicLayoutComponent);
    fixture.detectChanges();
  });

  it('renders routed public content followed by the shared site footer', () => {
    expect(fixture.nativeElement.querySelector('router-outlet')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('app-public-footer')).toBeTruthy();
  });

  it('keeps the workspace footer mode while the profile loads and restores the public view for recovery', async () => {
    await TestBed.inject(Router).navigateByUrl('/tools/compare');
    state.set('loading-profile');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-public-footer')).toBeNull();

    state.set('recovery');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.public-footer__brand')).toBeTruthy();
  });

  it('switches footer modes across routes and restores the public view on sign-out', async () => {
    const router = TestBed.inject(Router);
    const page: HTMLElement = fixture.nativeElement;

    for (const path of paths) {
      await router.navigateByUrl('/' + path);
      fixture.detectChanges();
      expect(page.querySelector('.public-footer__brand'), path).toBeTruthy();

      state.set('ready');
      fixture.detectChanges();

      if (['privacy', 'terms', 'policies'].includes(path)) {
        expect(page.querySelector('.public-footer__brand'), path).toBeNull();
        expect(page.querySelectorAll('footer a'), path).toHaveLength(5);

        for (const link of ['privacy', 'terms', 'policies']) {
          expect(page.querySelector(`footer a[href="/${link}"]`), path).toBeTruthy();
        }
      } else if (path === 'press') {
        expect(page.querySelector('.public-footer__brand')).toBeTruthy();
      } else {
        expect(page.querySelector('app-public-footer'), path).toBeNull();
      }

      state.set('signed-out');
      fixture.detectChanges();
      expect(page.querySelector('.public-footer__brand'), path).toBeTruthy();
    }
  });
});
