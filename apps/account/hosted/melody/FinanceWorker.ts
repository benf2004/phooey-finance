import app from "./index";
import {financeIdentityEnvironment} from "./FinanceOrigin";
import type { typeConfig } from "configs";

// No public route is bound to this service. The hosted gateway performs
// exact first-party route/client checks before forwarding a browser request.
export default {
  fetch(request:Request,env:typeConfig.Bindings & {ACCOUNT_AUTH_ORIGIN?:string},ctx:ExecutionContext) {
    return app.fetch(request,financeIdentityEnvironment(env,request.url),ctx);
  },
};
