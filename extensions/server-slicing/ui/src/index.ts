// The bundle's entry. The app imports this file and calls what it default
// exports, handing it the one object a module receives.
import { defineModule } from '@prusa/connect-ui/slots';

import { apiOn } from './api';
import { goTo } from './go';
import { holdSession } from './session';
import { ModelSlicesTab, SlicerRoute } from './views';
import './styles.css';

export default defineModule((host) => {
  holdSession({ host, api: apiOn(host) });

  host.register.page('slicer', SlicerRoute);
  host.register.fileTab('slices', ModelSlicesTab);

  // Open in slicer puts a model on the build plate. Slice without opening, on
  // a project's page, opens the slice dialog instead.
  const openFile = (query: URLSearchParams): Promise<void> => {
    goTo(`${host.pageHref('slicer')}?${query}`);

    return Promise.resolve();
  };
  host.register.fileAction('slice', (fileRef) =>
    openFile(new URLSearchParams({ slice: fileRef })),
  );
  host.register.fileAction('prepare', (fileRef) =>
    openFile(new URLSearchParams({ tab: 'prepare', model: fileRef })),
  );
});
