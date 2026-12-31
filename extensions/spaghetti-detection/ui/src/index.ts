// The bundle's entry. The app imports this file and calls what it default
// exports, handing it the one object a module receives.
//
// `defineModule` is an identity function. It exists so an author gets the
// host's types at this call site without importing the host.
import { defineModule } from '@prusa/connect-ui/slots';

import { AlertLine } from './alert-line';
import { serviceOn } from './api';
import { DetectorSettings } from './detector-settings';
import { holdHost } from './host';
import { SpaghettiTab } from './spaghetti-tab';
import { FleetAlerts, holdAlerts } from './stores';
import './styles.css';

export default defineModule((host) => {
  // The host arrives before any component is mounted, so it is held rather
  // than threaded down.
  holdHost(host);
  holdAlerts(new FleetAlerts(serviceOn(host), host.signal), host.signal);

  // Every registration below is held to `contributes` in module.yaml: a name
  // the manifest does not declare is refused at run time and the app drops
  // this module.
  host.register.deviceTab('spaghetti', SpaghettiTab);
  host.register.deviceCard('alert', AlertLine);
  host.register.settings('detector', DetectorSettings);
});
