// The windows open on the PC: what is running, bringing one to the front, and asking one to close.
const koffi = require('koffi');

function windows() {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const each = koffi.proto('bool __stdcall PortalWindowProc(void *hwnd, intptr_t lParam)');
  const EnumWindows = user32.func('bool __stdcall EnumWindows(PortalWindowProc *cb, intptr_t lParam)');
  const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(void *hwnd)');
  const IsIconic = user32.func('bool __stdcall IsIconic(void *hwnd)');
  const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void *hwnd, _Out_ uint16_t *text, int max)');
  const GetWindowLongW = user32.func('int32_t __stdcall GetWindowLongW(void *hwnd, int index)');
  const GetWindow = user32.func('void * __stdcall GetWindow(void *hwnd, uint32_t command)');
  const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)');
  const ShowWindow = user32.func('bool __stdcall ShowWindow(void *hwnd, int command)');
  const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(void *hwnd)');
  const PostMessageW = user32.func('bool __stdcall PostMessageW(void *hwnd, uint32_t message, uintptr_t wParam, intptr_t lParam)');
  const DwmGetWindowAttribute = dwmapi.func('long __stdcall DwmGetWindowAttribute(void *hwnd, uint32_t attribute, _Out_ uint32_t *value, uint32_t size)');
  const OpenProcess = kernel32.func('void * __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)');
  const CloseHandle = kernel32.func('bool __stdcall CloseHandle(void *handle)');
  const QueryFullProcessImageNameW = kernel32.func('bool __stdcall QueryFullProcessImageNameW(void *process, uint32_t flags, _Out_ uint16_t *name, _Inout_ uint32_t *size)');

  const wide = (buffer, length) => String.fromCharCode(...buffer.subarray(0, length));
  const program = (pid) => {
    const process = OpenProcess(0x1000, false, pid);
    if (!process) return '';
    const name = new Uint16Array(1024), size = [name.length];
    const ok = QueryFullProcessImageNameW(process, 0, name, size);
    CloseHandle(process);
    return ok ? wide(name, size[0]) : '';
  };
  let handles = new Map();

  return {
    // The windows that would have a button on the taskbar.
    list() {
      const found = [];
      handles = new Map();
      EnumWindows((hwnd) => {
        if (!IsWindowVisible(hwnd)) return true;
        const style = GetWindowLongW(hwnd, -20);
        if (style & 0x80 || (GetWindow(hwnd, 4) && !(style & 0x40000))) return true; // a tool window, or one belonging to another
        const hidden = [0];
        DwmGetWindowAttribute(hwnd, 14, hidden, 4);
        if (hidden[0]) return true; // Windows keeps some on the list that are not really there
        const text = new Uint16Array(300);
        const title = wide(text, GetWindowTextW(hwnd, text, text.length));
        if (!title || title === 'Program Manager') return true;
        const pid = [0];
        GetWindowThreadProcessId(hwnd, pid);
        const id = String(koffi.address(hwnd));
        handles.set(id, hwnd);
        found.push({ id, title, pid: pid[0], path: program(pid[0]) });
        return true;
      }, 0);
      return found;
    },
    // Only a window from the last list can be named.
    focus(id) {
      const hwnd = handles.get(id);
      if (!hwnd) return false;
      if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
      return SetForegroundWindow(hwnd);
    },
    // The same as pressing its X: the program can still ask to save.
    close(id) {
      const hwnd = handles.get(id);
      return !!hwnd && PostMessageW(hwnd, 0x10, 0, 0);
    },
  };
}
module.exports = { windows };
