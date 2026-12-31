import { Location } from '@angular/common';
import { provideLocationMocks } from '@angular/common/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { filter, firstValueFrom } from 'rxjs';
import { it, expect, vi } from 'vitest';
import { listenForAndroidAppLink, takeAndroidAppLink } from '../firebase/android-beta';
import { eventRoutes } from '../event.routing.module';
import { AndroidActivityShareService } from './android-activity-share.service';

vi.mock('../firebase/android-beta', () => ({
  listenForAndroidAppLink: vi.fn(),
  takeAndroidAppLink: vi.fn(),
}));

const origin = 'https://beta.quantified-self.io';
const firstPath = '/share/event/owner/first-event';
const savedWorkspace = '/settings';

@Component({ template: 'Route opened' })
class Destination {}

function setup(...launchLinks: string[]) {
  const pending = [...launchLinks];
  const resolveShare = vi.fn(() => 'public resolver');
  const enterWorkspace = vi.fn(() => true);
  const remove = vi.fn().mockResolvedValue(undefined);
  let notify = () => {};

  vi.mocked(listenForAndroidAppLink).mockReset().mockImplementation(async (_event, listener) => {
    notify = listener;

    return { remove };
  });
  vi.mocked(takeAndroidAppLink).mockReset().mockImplementation(async () => pending.shift() ?? null);
  TestBed.configureTestingModule({ providers: [
    provideLocationMocks(),
    provideRouter([
      { path: 'settings', component: Destination, canActivate: [enterWorkspace] },
      {
        path: 'share/event/:userID/:eventID',
        data: { shareKind: 'event' },
        children: [{ ...eventRoutes[0], component: Destination, resolve: { event: resolveShare } }],
      },
    ]),
  ] });
  TestBed.inject(Location).replaceState(savedWorkspace);

  return {
    service: TestBed.inject(AndroidActivityShareService), router: TestBed.inject(Router),
    pending, notify: () => notify(), resolveShare, enterWorkspace, remove,
  };
}

it('uses the cold Activity link as the first navigation instead of the saved workspace', async () => {
  const { service, router, resolveShare, enterWorkspace } = setup(origin + firstPath);
  await service.prepareInitialUrl();
  await RouterTestingHarness.create();
  const opened = firstValueFrom(router.events.pipe(filter(event => event instanceof NavigationEnd)));
  router.initialNavigation();
  await opened;
  expect(router.url).toBe(firstPath);
  expect(resolveShare).toHaveBeenCalledOnce();
  expect(enterWorkspace).not.toHaveBeenCalled();
  expect(takeAndroidAppLink).toHaveBeenCalledExactlyOnceWith('takeActivityShareLink');
});

it('drains cold and warm notifications once, without replaying on another launcher navigation', async () => {
  const { service, router, pending, notify, resolveShare, remove } = setup(origin + firstPath);
  await service.prepareInitialUrl();
  await RouterTestingHarness.create(firstPath);
  await service.startWatching();
  const warmPath = '/share/event/owner/second-event';
  pending.push(origin + warmPath);
  notify();
  notify();
  await vi.waitFor(() => expect(router.url).toBe(warmPath));
  await router.navigateByUrl(savedWorkspace);
  notify();
  await service.startWatching();
  expect(resolveShare).toHaveBeenCalledTimes(2);
  expect(router.url).toBe(savedWorkspace);
  TestBed.resetTestingModule();
  expect(remove).toHaveBeenCalledOnce();
});

it('does not navigate to private, comparison, or malformed links from the bridge', async () => {
  const { service, router, notify, pending, resolveShare, enterWorkspace } = setup();
  await RouterTestingHarness.create(savedWorkspace);
  await service.startWatching();
  pending.push(...[
    origin + '/user/owner/event/private', origin + '/share/comparison/owner/event',
    origin + '/share/event/owner/event/extra', origin + '/share/event/%2E%2E/event',
    origin + '/share/event/owner/event%2Fnext', origin + firstPath + '?next=/settings',
    origin + '/share/event/owner/event;x=1', origin + firstPath + '\n',
    'https://other.example' + firstPath, 'https://beta.quantified-self.io:443' + firstPath,
  ]);
  const navigate = vi.spyOn(router, 'navigateByUrl');
  notify();
  await vi.waitFor(() => expect(pending).toHaveLength(0));
  expect(navigate).not.toHaveBeenCalled();
  expect(resolveShare).not.toHaveBeenCalled();
  expect(enterWorkspace).toHaveBeenCalledOnce();
});

it('revalidates an explicit tap on the Activity already open with view state', async () => {
  const { service, pending, notify, resolveShare } = setup();
  await RouterTestingHarness.create(firstPath + '?view=summary#details');
  await service.startWatching();
  pending.push(origin + firstPath);
  notify();
  await vi.waitFor(() => expect(resolveShare).toHaveBeenCalledTimes(2));
});
