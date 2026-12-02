import assert from "node:assert/strict";
import test from "node:test";
import Stripe from "stripe";

type User = { id: string; email: string; pendingEmail: string|null; passwordHash: string; firstName: string|null; lastName: string|null; username: string|null; avatarUrl: null; salutation: null; role: "CUSTOMER"; emailVerifiedAt: Date|null };
type Token = { id: string; userId: string; tokenHash: string; usedAt: Date|null; expiresAt: Date };
type Session = { userId: string; tokenHash: string; expiresAt: Date };
type Mail = { from: string; to: string; subject: string; html: string; text: string };
const users: User[] = [];
const verifyTokens: Token[] = [];
const resetTokens: Token[] = [];
const sessions: Session[] = [];
const messages: Mail[] = [];
let counter = 0;
let order: Record<string, any> | null = null;
let sessionCookie: string | null = null;
let failCartLookup = false;
const originalFetch = globalThis.fetch;
const empty = () => ({ count: 0 });
const userLocks = new Map<string, Promise<void>>();
const rateBuckets = new Map<string, {count:number;resetAt:Date}>();
let afterUserRead: (() => Promise<void>) | undefined;

function tokenMatches(record: Token, where: Record<string,any>) {
  return record.tokenHash === where.tokenHash &&
    (where.usedAt === undefined || record.usedAt === where.usedAt) &&
    (!where.expiresAt?.gt || record.expiresAt > where.expiresAt.gt);
}
const testDb: any = {
  user: {
    findUnique: async ({where,select}: any) => {
      const user=users.find(u => where.email ? u.email === where.email : u.id === where.id);
      const snapshot=user ? {...user} : null;
      if (!select && afterUserRead) await afterUserRead();
      return snapshot;
    },
    findFirst: async ({where}: any) => users.find(u => where.id?.not && u.id === where.id.not ? false : where.username
      ? Boolean(u.username && u.username === where.username)
      : where.OR?.some((condition:any) => condition.email ? u.email===condition.email : condition.pendingEmail ? u.pendingEmail===condition.pendingEmail : false)) || null,
    create: async ({data}: any) => {
      const u: User = { id: `test-user-${++counter}`, emailVerifiedAt: null, pendingEmail:null, role:"CUSTOMER", avatarUrl:null, salutation:null, username:null, firstName:null, lastName:null, ...data };
      users.push(u); return u;
    },
    update: async ({where,data}: any) => {
      const u=users.find(u=>u.id===where.id);
      if(!u)throw Error("test: missing user");Object.assign(u,data);return u;
    },
  },
  emailVerificationToken: {
    create: async ({data}:any) => {const token:Token={id:`vt_${++counter}`,usedAt:null,...data};verifyTokens.push(token);return token;},
    findFirst: async ({where}:any) => verifyTokens.find(t=>tokenMatches(t,where)) || null,
    update: async ({where,data}:any) => {const token=verifyTokens.find(t=>t.id===where.id);Object.assign(token!,data);return token;},
    deleteMany: async ({where}:any) => {
      let removed=0;
      for(let i=verifyTokens.length-1;i>=0;i--) if(verifyTokens[i].userId===where.userId){verifyTokens.splice(i,1);removed++}
      return {count:removed};
    },
  },
  passwordResetToken: {
    create: async ({data}:any) => {const token:Token={id:`rt_${++counter}`,usedAt:null,...data};resetTokens.push(token);return token;},
    findFirst: async ({where}: any) => resetTokens.find(t=>where.id
      ? t.id===where.id&&t.userId===where.userId&&t.usedAt===where.usedAt&&t.expiresAt>where.expiresAt.gt
      : tokenMatches(t,where)) || null,
    updateMany: async ({where,data}:any) => {
      const token=resetTokens.find(t=>t.id===where.id&&
        (where.usedAt===undefined||t.usedAt===where.usedAt)&&
        (!where.expiresAt?.gt||t.expiresAt>where.expiresAt.gt));
      if(!token)return {count:0};Object.assign(token,data);return {count:1};
    },
    deleteMany: async ({where}:any) => {
      let removed=0;
      for(let i=resetTokens.length-1;i>=0;i--)
        if(resetTokens[i].userId===where.userId&&(where.usedAt===undefined||resetTokens[i].usedAt===where.usedAt)){
          resetTokens.splice(i,1);removed++;
        }
      return {count:removed};
    },
  },
  userSession: {
    create: async ({data}:any) => {sessions.push(data);return data;},
    findFirst: async ({where}:any) => {
      const s=sessions.find(s=>s.tokenHash===where.tokenHash&&s.expiresAt>where.expiresAt.gt);
      return s ? {...s,user:users.find(u=>u.id===s.userId)} : null;
    },
    deleteMany: async ({where}:any) => {
      let removed=0;
      for(let i=sessions.length-1;i>=0;i--)
        if(sessions[i].userId===where.userId&&
          (!where.tokenHash?.not||sessions[i].tokenHash!==where.tokenHash.not)){
          sessions.splice(i,1);removed++;
        }
      return {count:removed};
    },
  },
  order: {
    findUnique: async ({where}:any) => order?.id===where.id ? order : null,
    findFirst: async ({where}:any) => order?.id===where.id&&
      (where.userId===undefined||order?.userId===where.userId)&&
      (where.guestAccessTokenHash===undefined||order?.guestAccessTokenHash===where.guestAccessTokenHash)
        ? order : null,
    updateMany: async ({where,data}:any) => {
      if(!order||order.id!==where.id||!where.status?.in?.includes(order.status))return {count:0};
      Object.assign(order,data);return {count:1};
    },
  },
  cart:{findUnique:async()=>{
    if (failCartLookup) throw new Error("cart lookup failed");
    return null;
  }},
  cartItem:{deleteMany:async()=>empty()},
  $transaction: async (steps:any) => {
    if (typeof steps !== "function") return Promise.all(steps);
    const releases: Array<() => void> = [];
    const savedOrder=order ? {...order} : null;
    const tx = {
      ...testDb,
      $queryRaw: async (_query: TemplateStringsArray, userId: string) => {
        const previous = userLocks.get(userId) || Promise.resolve();
        let unlock!: () => void;
        const current = new Promise<void>(resolve => { unlock = resolve; });
        const tail = previous.then(() => current);
        userLocks.set(userId, tail);
        await previous;
        releases.push(() => {
          unlock();
          if (userLocks.get(userId) === tail) userLocks.delete(userId);
        });
        return [];
      },
    };
    try {
      return await steps(tx);
    } catch (error) {
      if (order && savedOrder) Object.assign(order,savedOrder);
      throw error;
    } finally {
      releases.reverse().forEach(release => release());
    }
  },
  $queryRaw: async (_query:TemplateStringsArray,key:string,windowMs:number) => {
    const now=Date.now();
    const current=rateBuckets.get(key);
    if(!current||current.resetAt.getTime()<=now){
      const next={count:1,resetAt:new Date(now+windowMs)};rateBuckets.set(key,next);return [next];
    }
    current.count+=1;return [current];
  },
  $executeRaw: async () => 0,
};

// db.ts supports global.prisma in development/test; no database connections.
(globalThis as unknown as {prisma:unknown}).prisma=testDb;
process.env.DATABASE_URL="postgresql://not-connected:fake@127.0.0.1:5432/test";
process.env.RESEND_API_KEY="re_FAKE_TEST_NEVER_REAL";
process.env.MAIL_PROVIDER="resend";
process.env.MAIL_FROM="Alps3Dp <order@alps3dp.ch>";
process.env.MAIL_SUPPORT_EMAIL="support@example.test";
process.env.ADMIN_ORDER_EMAIL="owner@example.test";
process.env.NEXT_PUBLIC_APP_URL="https://www.alps3dp.ch";
process.env.STRIPE_SECRET_KEY="sk_test_SAFELY_FAKE";
process.env.STRIPE_WEBHOOK_SECRET="whsec_local_fake_test";
process.env.TRUSTED_PROXY="1";

globalThis.fetch = (async (input: RequestInfo|URL, init?:RequestInit) => {
  const url=typeof input==="string"?input:input instanceof URL?input.href:input.url;
  assert.equal(url, "https://api.resend.com/emails");
  const body=init?.body || (input instanceof Request ? await input.text():undefined);
  assert.ok(body,"Test intercepted email payload is required");
  messages.push(JSON.parse(String(body)) as Mail);
  return new Response(JSON.stringify({id:`mock_email_${messages.length}`}),{
    status:200,headers:{"content-type":"application/json"}
  });
}) as typeof fetch;

let routes: Record<string,any>={};
test.before(async()=>{
  const modules=await Promise.all([
    import("../src/app/api/auth/register/route"),
    import("../src/app/api/auth/login/route"),
    import("../src/app/api/auth/verify-email/route"),
    import("../src/app/api/auth/resend-verification/route"),
    import("../src/app/api/password/forgot/route"),
    import("../src/app/api/password/reset/route"),
    import("../src/app/api/contact/route"),
    import("../src/app/api/webhooks/payment/route"),
    import("../src/app/api/account/email/route"),
    import("../src/app/api/account/password/route"),
    import("../src/lib/success-order"),
  ]);
  const keys=["register","login","verify","resend","forgot","reset","contact","webhook","changeEmail","changePassword","successOrder"];
  keys.forEach((key,i)=>{routes[key]=modules[i];});
});
test.after(()=>{globalThis.fetch=originalFetch;delete (globalThis as unknown as {prisma?:unknown}).prisma;});

const post=(endpoint:string,body:unknown,ip:string) =>
  new Request("https://www.alps3dp.ch"+endpoint,{
    method:"POST",
    headers:{"content-type":"application/json","x-forwarded-for":ip},
    body:JSON.stringify(body),
  });
const tokenFromMail=(message: Mail,pattern:RegExp) => {
  const found=message.html.match(pattern);
  assert.ok(found,"Token URL not present in mail");return found[1];
};

test("Registration, resend verification, link consumption, email change and re-verification",async()=>{
  const result=await routes.register.POST(post("/api/auth/register",{
    firstName:"Lara",lastName:"Mailtest",email:"test1@example.test",
    password:"CorrectPassword123",
  },"192.0.2.13"));
  assert.equal(result.status,200);
  assert.equal(users.length,1);
  assert.equal(messages.length,1);
  assert.match(messages[0].subject,/Willkommen/);
  assert.ok(messages[0].text);
  const originalToken=tokenFromMail(messages[0],/api\/auth\/verify-email\?token=([a-f0-9]+)/);

  // Session is created during signup. Concurrent resend and email change must
  // serialize recipient reads and leave only one usable verification link.
  const cookie=result.headers.get("set-cookie");
  assert.ok(cookie);
  sessionCookie=cookie;
  const resendRequest=new Request("https://www.alps3dp.ch/api/auth/resend-verification",{
    method:"POST",headers:{"cookie":cookie!,"x-forwarded-for":"192.0.2.16"},
  });
  const changeRequest=new Request("https://www.alps3dp.ch/api/account/email",{
    method:"PATCH",headers:{"content-type":"application/json","cookie":cookie!,"x-forwarded-for":"192.0.2.18"},
    body:JSON.stringify({newEmail:"changed@example.test",currentPassword:"CorrectPassword123"}),
  });
  const [resend,change]=await Promise.all([
    routes.resend.POST(resendRequest),
    routes.changeEmail.PATCH(changeRequest),
  ]);
  assert.equal(resend.status,200);
  assert.equal(change.status,200);
  assert.equal(users[0].email,"test1@example.test");
  assert.equal(users[0].pendingEmail,"changed@example.test");
  assert.equal(users[0].emailVerifiedAt,null);
  assert.equal(verifyTokens.filter(token=>token.userId===users[0].id).length,1);
  const reservedRegistration=await routes.register.POST(post("/api/auth/register",{
    email:"changed@example.test",password:"AnotherPassword123",
  },"192.0.2.22"));
  assert.equal(reservedRegistration.status,409);
  assert.equal(users.length,1,"Pending email addresses must remain reserved");
  const resetBeforeEmailChange=await routes.forgot.POST(post("/api/password/forgot",{
    email:"test1@example.test",
  },"192.0.2.23"));
  assert.equal(resetBeforeEmailChange.status,200);
  const staleResetToken=tokenFromMail(messages[messages.length-1],/auth\/reset-password\?token=([a-f0-9]+)/);

  const issuedMessages=messages.slice(1).filter(message => message.html.includes("/api/auth/verify-email?token="));
  assert.ok(messages.some(message => message.to === "test1@example.test" && message.subject.includes("Änderung")));
  const issuedTokens=issuedMessages.map(message =>
    tokenFromMail(message,/api\/auth\/verify-email\?token=([a-f0-9]+)/));
  assert.equal(new Set(issuedTokens).size,2);
  const scannerGet=await routes.verify.GET(new Request(
    "https://www.alps3dp.ch/api/auth/verify-email?token="+originalToken));
  assert.match(scannerGet.headers.get("location")||"",/\/auth\/verify-email\?token=/);
  const verificationResults=await Promise.all(issuedTokens.map(async token => {
    const response=await routes.verify.POST(post("/api/auth/verify-email",{token},"192.0.2.19"));
    return {token,success:response.ok};
  }));
  const successful=verificationResults.filter(result=>result.success);
  assert.equal(successful.length,1);
  const finalToken=successful[0].token;
  const finalMessage=issuedMessages.find(message =>
    tokenFromMail(message,/api\/auth\/verify-email\?token=([a-f0-9]+)/)===finalToken);
  assert.equal(finalMessage?.to,"changed@example.test");
  assert.equal(users[0].email,"changed@example.test");
  assert.equal(users[0].pendingEmail,null);
  assert.ok(users[0].emailVerifiedAt);
  assert.equal(resetTokens.some(token=>token.userId===users[0].id&&token.usedAt===null),false);
  const staleReset=await routes.reset.POST(post("/api/password/reset",{
    token:staleResetToken,password:"MyNewPassword123",
  },"192.0.2.24"));
  assert.equal(staleReset.status,400,"Email confirmation invalidates reset links sent to the old address");
  const replay=await routes.verify.POST(post("/api/auth/verify-email",{token:finalToken},"192.0.2.20"));
  assert.equal(replay.status,400);
});

test("Email changes reject a password changed after the initial read",async()=>{
  assert.ok(sessionCookie);
  let release!: () => void;
  let signalRead!: () => void;
  const read=new Promise<void>(resolve => {signalRead=resolve;});
  const resume=new Promise<void>(resolve => {release=resolve;});
  afterUserRead=async()=>{afterUserRead=undefined;signalRead();await resume;};
  const changeEmail=routes.changeEmail.PATCH(new Request("https://www.alps3dp.ch/api/account/email",{
    method:"PATCH",
    headers:{"content-type":"application/json","cookie":sessionCookie!,"x-forwarded-for":"192.0.2.29"},
    body:JSON.stringify({newEmail:"attacker@example.test",currentPassword:"CorrectPassword123"}),
  }));
  await read;
  const changePassword=(currentPassword:string,newPassword:string)=>routes.changePassword.PATCH(new Request(
    "https://www.alps3dp.ch/api/account/password",{
      method:"PATCH",
      headers:{"content-type":"application/json","cookie":sessionCookie!,"x-forwarded-for":"192.0.2.30"},
      body:JSON.stringify({currentPassword,newPassword}),
    }));
  try {
    assert.equal((await changePassword("CorrectPassword123","TemporaryPassword123")).status,200);
  } finally {
    release();
  }
  const messageCount=messages.length;
  assert.equal((await changeEmail).status,401);
  assert.equal(users[0].pendingEmail,null);
  assert.equal(verifyTokens.some(token=>token.userId===users[0].id),false);
  assert.equal(messages.length,messageCount);
  assert.equal((await changePassword("TemporaryPassword123","CorrectPassword123")).status,200);
});

test("Signed-in password changes revoke pending email changes atomically",async()=>{
  assert.ok(sessionCookie);
  users[0].pendingEmail="attacker@example.test";
  verifyTokens.push({
    id:"pending-email-token",
    userId:users[0].id,
    tokenHash:"pending-email-token-hash",
    usedAt:null,
    expiresAt:new Date(Date.now()+60_000),
  });
  const response=await routes.changePassword.PATCH(new Request("https://www.alps3dp.ch/api/account/password",{
    method:"PATCH",
    headers:{"content-type":"application/json","cookie":sessionCookie!,"x-forwarded-for":"192.0.2.28"},
    body:JSON.stringify({currentPassword:"CorrectPassword123",newPassword:"ChangedPassword123"}),
  }));
  assert.equal(response.status,200);
  assert.equal(users[0].pendingEmail,null);
  assert.equal(verifyTokens.some(token=>token.userId===users[0].id),false);
  assert.equal(sessions.length,1,"The current session remains active");
});

test("Reset mails, invalidating older tokens, one-time reset, and session invalidation",async()=>{
  messages.length=0;
  const [first,second]=await Promise.all([
    routes.forgot.POST(post("/api/password/forgot",{email:"changed@example.test"},"192.0.2.20")),
    routes.forgot.POST(post("/api/password/forgot",{email:"changed@example.test"},"192.0.2.21")),
  ]);
  assert.equal(first.status,200);
  assert.equal(second.status,200);
  assert.equal(messages.length,2);
  const resetTokensFromMail=messages.map(message =>
    tokenFromMail(message,/auth\/reset-password\?token=([a-f0-9]+)/));
  assert.equal(new Set(resetTokensFromMail).size,2);
  assert.equal(resetTokens.filter(token=>token.userId===users[0].id&&token.usedAt===null).length,1);

  const before=sessions.length;
  assert.ok(before>0);
  users[0].pendingEmail="another-attacker@example.test";
  verifyTokens.push({
    id:"pending-email-token-reset",
    userId:users[0].id,
    tokenHash:"pending-email-token-reset-hash",
    usedAt:null,
    expiresAt:new Date(Date.now()+60_000),
  });
  const resetResults=[];
  for (const [index,token] of resetTokensFromMail.entries()) {
    const response=await routes.reset.POST(post("/api/password/reset",{
      token,password:"MyNewPassword123",
    },`192.0.2.${23+index}`));
    resetResults.push({token,status:response.status});
  }
  assert.deepEqual(resetResults.map(result=>result.status).sort(),[200,400]);
  const acceptedToken=resetResults.find(result=>result.status===200)?.token;
  assert.ok(acceptedToken);
  assert.equal(sessions.length,0,"All old sessions must be invalidated");
  assert.equal(users[0].pendingEmail,null);
  assert.equal(verifyTokens.some(token=>token.userId===users[0].id),false);
  const replay=await routes.reset.POST(post("/api/password/reset",{
    token:acceptedToken,password:"AnotherPassword123",
  },"192.0.2.24"));
  assert.equal(replay.status,400);
  const bad=await routes.login.POST(post("/api/auth/login",{
    email:"changed@example.test",password:"CorrectPassword123",
  },"192.0.2.25"));
  assert.equal(bad.status,401);
  const good=await routes.login.POST(post("/api/auth/login",{
    email:"changed@example.test",password:"MyNewPassword123",
  },"192.0.2.26"));
  assert.equal(good.status,200);
  assert.equal(messages.filter(m=>m.subject.includes("Willkommen")).length,0,
    "Login must not repeat an earlier registration welcome email");
  assert.equal(messages.some(m=>m.subject.includes("Neue Anmeldung")),false,
    "Routine logins must not block on or send repetitive security email");
});

test("Guest success-order data requires its capability and account-order ownership",async()=>{
  const {hashOpaqueToken}=await import("../src/lib/security");
  const previousOrder=order;
  const guestAccess="a".repeat(64);
  try {
    order={
      id:"guest-order",
      status:"PAID",
      userId:null,
      guestCartId:"guest-cart-id",
      guestAccessTokenHash:hashOpaqueToken(guestAccess),
      items:[{productId:"private-product",quantity:2}],
    };
    assert.equal(await routes.successOrder.getSuccessPageOrder("guest-order",null),null);
    assert.equal(await routes.successOrder.getSuccessPageOrder("guest-order",null,"b".repeat(64)),null);
    assert.deepEqual(await routes.successOrder.getSuccessPageOrder("guest-order",null,guestAccess),order);

    order={...order,id:"account-order",userId:"owner-id"};
    assert.equal(await routes.successOrder.getSuccessPageOrder("account-order","other-id"),null);
    assert.deepEqual(await routes.successOrder.getSuccessPageOrder("account-order","owner-id"),order);
  } finally {
    order=previousOrder;
  }
});

test("Guest cart cleanup consumes only its checkout snapshot once",async()=>{
  const storage=new Map<string,string>();
  const previousWindow=(globalThis as any).window;
  const previousStorage=(globalThis as any).localStorage;
  (globalThis as any).window={dispatchEvent:()=>true};
  (globalThis as any).localStorage={
    getItem:(key:string)=>storage.get(key)||null,
    setItem:(key:string,value:string)=>storage.set(key,value),
    removeItem:(key:string)=>storage.delete(key),
  };
  try {
    const cart=await import("../src/lib/guest-cart");
    cart.addToGuestCart("product-a",2);
    const cartId=cart.getGuestCartId();
    cart.addToGuestCart("product-a",1);
    cart.consumeGuestCartOrder("order-a",cartId,[{productId:"product-a",quantity:2}]);
    assert.deepEqual(cart.getGuestCart(),[{productId:"product-a",quantity:1}]);
    cart.consumeGuestCartOrder("order-a",cartId,[{productId:"product-a",quantity:2}]);
    assert.deepEqual(cart.getGuestCart(),[{productId:"product-a",quantity:1}]);

    cart.saveGuestCart([{productId:"product-a",quantity:1}]);
    const newCartId=cart.getGuestCartId();
    cart.saveGuestCart([]);
    cart.addToGuestCart("product-a",1);
    cart.consumeGuestCartOrder("order-c",newCartId,[{productId:"product-a",quantity:1}]);
    assert.deepEqual(cart.getGuestCart(),[{productId:"product-a",quantity:1}]);

    cart.saveGuestCart([]);
    cart.addToGuestCart("product-b",1);
    cart.consumeGuestCartOrder("order-b",cartId,[{productId:"product-b",quantity:1}]);
    assert.deepEqual(cart.getGuestCart(),[{productId:"product-b",quantity:1}]);
  } finally {
    if (previousWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window=previousWindow;
    if (previousStorage === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage=previousStorage;
  }
});

test("Client IP headers are trusted only behind an explicitly configured proxy",async()=>{
  const {getClientIp}=await import("../src/lib/rate-limit");
  const previousTrustedProxy=process.env.TRUSTED_PROXY;
  const previousVercel=process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    process.env.TRUSTED_PROXY="0";
    const request=new Request("https://www.alps3dp.ch",{
      headers:{"x-real-ip":"192.0.2.40","x-forwarded-for":"192.0.2.41"},
    });
    assert.equal(getClientIp(request),"unknown");
    process.env.TRUSTED_PROXY="1";
    assert.equal(getClientIp(request),"192.0.2.40");
    assert.equal(getClientIp(new Request("https://www.alps3dp.ch",{
      headers:{"x-forwarded-for":"invalid, 192.0.2.42"},
    })),"192.0.2.42");
  } finally {
    if (previousTrustedProxy === undefined) delete process.env.TRUSTED_PROXY;
    else process.env.TRUSTED_PROXY=previousTrustedProxy;
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL=previousVercel;
  }
});

test("Login rate limits fall back while the new shared bucket table is not migrated",async()=>{
  const {Prisma}=await import("@prisma/client");
  const originalQueryRaw=testDb.$queryRaw;
  testDb.$queryRaw=async()=>{
    throw new Prisma.PrismaClientKnownRequestError(
      'Raw query failed. Code: `42P01`. Message: relation "RateLimitBucket" does not exist',
      {code:"P2010",clientVersion:"6.19.3",meta:{code:"42P01",message:'relation "RateLimitBucket" does not exist'}},
    );
  };
  try {
    const {checkRateLimit}=await import("../src/lib/rate-limit");
    const options={namespace:"migration-fallback-test",identifier:"test-account",limit:2,windowMs:60_000};
    assert.equal((await checkRateLimit(options)).limited,false);
    assert.equal((await checkRateLimit(options)).limited,false);
    assert.equal((await checkRateLimit(options)).limited,true);
  } finally {
    testDb.$queryRaw=originalQueryRaw;
  }
});

test("Support form generates both owner enquiry and customer acknowledgment",async()=>{
  messages.length=0;
  const result=await routes.contact.POST(post("/api/contact",{
    firstName:"Lara",lastName:"Mailtest",email:"changed@example.test",
    subject:"Frage zum Shop",message:"Könnt ihr mir helfen?",
  },"192.0.2.27"));
  assert.equal(result.status,200);
  assert.deepEqual(messages.map(m=>m.to),["Alp.Kasemi@alps3Dp.ch","support@example.test","changed@example.test"]);
});

test("Signed Stripe paid event sends customer and both operator emails, replay is deduplicated",async()=>{
  messages.length=0;
  order={
    id:"test-order-123",status:"PENDING",totalCents:4990,orderNumber:123,
    paymentProvider:"stripe",paymentReference:null,
    customerEmail:"buyer@example.test",customerName:"Lara",
    subtotalCents:4990,shippingCents:0,paymentMethod:"CARD",
    createdAt:new Date("2026-11-25T10:00:00Z"),userId:users[0].id,
    shippingAddress1:"Testweg 2",shippingAddress2:null,
    shippingZip:"8000",shippingCity:"Zürich",shippingCountry:"CH",
    items:[{productId:"test-product",product:{title:"3D Teil"},unitCents:4990,quantity:1}],
  };
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY!,{apiVersion:"2025-08-27.basil"});
  const event={
    id:"evt_live_123",object:"event",type:"checkout.session.completed",
    created:1764064800,livemode:true,
    data:{object:{id:"cs_live_123",object:"checkout.session",livemode:true,payment_status:"paid",
      metadata:{orderId:"test-order-123"},currency:"chf",amount_total:4990}},
  };
  const payload=JSON.stringify(event);
  const signature=stripe.webhooks.generateTestHeaderString({
    payload,secret:process.env.STRIPE_WEBHOOK_SECRET!,
  });
  const request=()=>new Request("https://www.alps3dp.ch/api/webhooks/payment",{
    method:"POST",headers:{"stripe-signature":signature},body:payload,
  });
  failCartLookup=true;
  try {
    await assert.rejects(routes.webhook.POST(request()),/cart lookup failed/);
  } finally {
    failCartLookup=false;
  }
  assert.equal(order.status,"PENDING","A failed cleanup must roll back the payment transition");
  assert.equal(messages.length,0);
  const first=await routes.webhook.POST(request());
  assert.equal(first.status,200);
  assert.equal(order.status,"PAID");
  assert.deepEqual(messages.map(m=>m.to),["buyer@example.test","Alp.Kasemi@alps3Dp.ch","owner@example.test"]);
  const second=await routes.webhook.POST(request());
  assert.equal(second.status,200);
  assert.equal((await second.json()).deduplicated,true);
  assert.equal(messages.length,3);
});

test("Stripe webhook rejects a session from the wrong provider when no reference is stored",async()=>{
  messages.length=0;
  order={
    id:"test-order-mode-mismatch",status:"PENDING",totalCents:4990,
    paymentProvider:"stripe-test",paymentReference:null,
  };
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY!,{apiVersion:"2025-08-27.basil"});
  const event={
    id:"evt_live_mode_mismatch",object:"event",type:"checkout.session.completed",
    created:1764064800,livemode:true,
    data:{object:{id:"cs_live_mode_mismatch",object:"checkout.session",livemode:true,payment_status:"paid",
      metadata:{orderId:"test-order-mode-mismatch"},currency:"chf",amount_total:4990}},
  };
  const payload=JSON.stringify(event);
  const signature=stripe.webhooks.generateTestHeaderString({
    payload,secret:process.env.STRIPE_WEBHOOK_SECRET!,
  });
  const response=await routes.webhook.POST(new Request("https://www.alps3dp.ch/api/webhooks/payment",{
    method:"POST",headers:{"stripe-signature":signature},body:payload,
  }));

  assert.equal(response.status,200);
  assert.equal((await response.json()).ignored,"provider-mismatch");
  assert.equal(order.status,"PENDING");
  assert.equal(order.paymentProvider,"stripe-test");
  assert.equal(messages.length,0);
});
