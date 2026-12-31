// The service layer: the module's own routes, and the one grant a person
// writes from its page, both through the host's client (svelte-data.md).
//
// `bind` comes from the typed client generated from `client/openapi.json`. The
// client the host hands over is in session mode, so the credential is the
// cookie the browser already holds, and a refusal is thrown as the problem
// document the server sent, with its `code`.
import type { ModuleHost } from '@prusa/connect-ui/slots';
import {
  bind,
  operationTable,
  type components,
} from 'spaghetti-detection-client';

/** The model: whether it is on the server, and who made it. */
export type Detector = components['schemas']['Detector'];

/** What a person chose for one printer. */
export type Choices = components['schemas']['Choices'];

/** What the module knows about one printer. */
export type Printer = components['schemas']['Printer'];

/** One picture that was looked at, and its score. */
export type Reading = components['schemas']['Reading'];

/** One alert, with the pictures behind it. */
export type Alert = components['schemas']['Alert'];

/** An alert nobody ended yet, as the fleet reads it. */
export type StandingAlert = components['schemas']['StandingAlert'];

/** What the stores need of the server. A test hands in a fake. */
export interface SpaghettiService {
  detector(signal?: AbortSignal): Promise<Detector>;
  /** Starts the download and answers the model as it is then. */
  download(): Promise<Detector>;
  /** Deletes the model from the server. */
  remove(): Promise<Detector>;
  /** Whether the person may download and delete the model. */
  mayConfigure(): Promise<boolean>;
  printer(printer: string, signal?: AbortSignal): Promise<Printer>;
  choose(printer: string, choices: Choices): Promise<Printer>;
  /** Ends an alert: a person looked, and the print is fine. */
  dismiss(printer: string, alert: string): Promise<Printer>;
  /**
   * Lets the module pause the printer, or takes that back. It is a grant on
   * the printer, written as the person, so the core decides whether they may
   * (ADR-20261119-fet).
   */
  letPause(printer: string, on: boolean): Promise<void>;
  /** The standing alerts of every printer the person may see. */
  standing(signal?: AbortSignal): Promise<readonly StandingAlert[]>;
}

/** The server, reached through the client the host handed this module. */
export const serviceOn = (host: ModuleHost): SpaghettiService => {
  const routes = bind(host.client);
  // Every call also ends with the host's signal, so nothing this module asked
  // for carries on once the person who admitted it has left.
  const ended = (signal?: AbortSignal): AbortSignal =>
    signal === undefined ? host.signal : AbortSignal.any([signal, host.signal]);

  return {
    detector: async (signal) => await routes.readDetector({}, ended(signal)),
    download: async () => await routes.downloadDetector({}, ended()),
    remove: async () => await routes.removeDetector({}, ended()),
    mayConfigure: async () =>
      (
        await host.client.checkAccess(
          {
            body: {
              object_type: 'resource_kind',
              object_id: 'sink',
              action: 'configure_resource',
            },
          },
          ended(),
        )
      ).allowed,
    printer: async (printer, signal) =>
      await routes.readPrinter({ path: { printer } }, ended(signal)),
    choose: async (printer, choices) =>
      await routes.choosePrinter({ path: { printer }, body: choices }, ended()),
    dismiss: async (printer, alert) =>
      await routes.dismissAlert({ path: { printer, alert } }, ended()),
    letPause: async (printer, on) => {
      const path = { object_type: 'device' as const, object_id: printer };
      const grant = { relation: 'operator', subject: host.self };
      if (on) await host.client.writeGrant({ path, body: grant }, ended());
      else await host.client.withdrawGrant({ path, query: grant }, ended());
    },
    standing: async (signal) =>
      (await routes.listAlerts({}, ended(signal))).items,
  };
};

/** Where an `img` reads one picture of an alert. */
export const alertPictureUrl = (
  host: ModuleHost,
  printer: string,
  alert: string,
  number: number,
): string =>
  host.client.transport.urlOf(operationTable['read-alert-picture'], {
    path: { printer, alert, number },
  });

/** Where an `img` reads the picture behind one score. */
export const readingPictureUrl = (
  host: ModuleHost,
  printer: string,
  reading: string,
): string =>
  host.client.transport.urlOf(operationTable['read-reading-picture'], {
    path: { printer, reading },
  });
