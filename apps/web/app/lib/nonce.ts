import { createContext } from "react";

/**
 * The nonce for the page being rendered. Only set on the server: browsers hide
 * it from scripts, and nothing inline is added after that.
 */
export const NonceContext = createContext<string | undefined>(undefined);
