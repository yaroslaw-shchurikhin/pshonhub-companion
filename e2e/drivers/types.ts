export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Tab {
  readonly id: string;
  navigate(url: string): Promise<void>;
  evaluate<T>(expression: string): Promise<T>;
  click(x: number, y: number): Promise<void>;
  press(key: string): Promise<void>;
  close(): Promise<void>;
}

export interface Driver {
  readonly name: string;
  readonly extensionOrigin: string;
  openTab(url: string): Promise<Tab>;
  background<T>(body: string): Promise<T>;
  suspendBackground(): Promise<void>;
  close(): Promise<void>;
}

export const KEY_CODES: Record<string, string> = {
  Enter: '',
  Tab: '',
  Escape: '',
  ArrowDown: '',
  ArrowUp: '',
};
