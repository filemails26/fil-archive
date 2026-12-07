import type {ReactNode} from "react";
import "./shadcn.css";
import "./theme-tokens.css";
import "./archive.css";

export const metadata = {title:"Yesha's FIL Archive"};
export default function Layout({children}:{children:ReactNode}) {
  return <html lang="en"><body>{children}</body></html>;
}
