import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import Header from '../Header';

let mockProvider = 'leaf';

jest.mock('recoil', () => ({ useRecoilValue: () => false }));
jest.mock('react-router-dom', () => ({ useParams: () => ({ conversationId: 'new' }) }));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { provider: mockProvider } }),
}));
jest.mock('~/hooks', () => ({ useHasAccess: () => true }));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: { presets: true, modelSelect: true } } }),
}));
jest.mock('../Menus', () => ({
  OpenSidebar: () => <button aria-label="Sidebar" />,
  PresetsMenu: () => <button aria-label="Presets" />,
  NewChat: () => null,
  HeaderMenu: () => null,
}));
jest.mock('../Menus/Endpoints/ModelSelector', () => () => <button aria-label="Model" />);
jest.mock('../ExportAndShareMenu', () => () => null);
jest.mock('../SubagentThreadLink', () => () => null);
jest.mock('../Menus/BookmarkMenu', () => () => null);
jest.mock('../TemporaryChat', () => ({ TemporaryChat: () => null }));
jest.mock('../AddMultiConvo', () => () => <button aria-label="Compare" />);
jest.mock('~/store', () => ({ __esModule: true, default: { sidebarExpanded: {} } }));
jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' '),
}));

describe('LEAF model toolbar layout', () => {
  beforeEach(() => {
    mockProvider = 'leaf';
  });

  test('LEAF has no model, preset, comparison controls or empty header row', () => {
    const { container } = render(<Header />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: 'Model' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Presets' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
  });

  test('retains the existing floating toolbar for non-LEAF accounts', () => {
    mockProvider = 'local';
    const { container } = render(<Header />);
    expect(container.firstChild).toHaveClass('absolute', 'top-0');
    expect(container.firstChild).not.toHaveClass('relative');
    expect(screen.getByRole('button', { name: 'Model' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Presets' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Compare' })).toBeInTheDocument();
  });
});
