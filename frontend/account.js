/* Local preview adapter. The private notebook is encrypted with a password-derived
   key and kept in IndexedDB. A production identity adapter can replace this object. */
window.validateNewPassword = function validateNewPassword(password) {
  const length = typeof password === "string" ? Array.from(password).length : 0;
  if (length < 15 || length > 256 || !password.trim())
    throw new Error("Use 15–256 characters, including at least one non-space character.");
};
window.createPreviewAccount = function createPreviewAccount(initialNotebook) {
  let dbPromise, unlocked;
  const bytes = n => crypto.getRandomValues(new Uint8Array(n));
  function store() {
    if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{
      const request=indexedDB.open("wanderhood-mobile",1);
      request.onupgradeneeded=()=>request.result.createObjectStore("accounts",{keyPath:"email"});
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>{dbPromise=null;reject(request.error);};
    });
    return dbPromise;
  }
  async function read(email){
    const db=await store();
    return new Promise((resolve,reject)=>{
      const r=db.transaction("accounts").objectStore("accounts").get(email);
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
  }
  async function keyFor(password,salt){
    const raw=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveKey"]);
    return crypto.subtle.deriveKey({name:"PBKDF2",salt,iterations:210000,hash:"SHA-256"},raw,{name:"AES-GCM",length:256},true,["encrypt","decrypt"]);
  }
  const recoverySlot="wanderhood-preview-recovery-v2";
  // Earlier previews kept this key even after explicit sign-out.
  try{sessionStorage.removeItem("wanderhood-preview-recovery");}catch{}
  async function remember(session){
    const key=await crypto.subtle.exportKey("jwk",session.key);
    try{sessionStorage.setItem(recoverySlot,JSON.stringify({email:session.email,key}));}catch{}
  }
  async function persist(session,notebook,create=false){
    const iv=bytes(12);
    const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv},session.key,new TextEncoder().encode(JSON.stringify(notebook)));
    const db=await store();
    await new Promise((resolve,reject)=>{
      const tx=db.transaction("accounts","readwrite"),accounts=tx.objectStore("accounts");
      const get=accounts.get(session.email);let conflict;
      get.onsuccess=()=>{
        const existing=get.result;
        if(create?!!existing:existing?.revision!==session.revision){
          conflict=create?"This email already has an account. Log in to continue.":"Your notebook changed in another tab. Sign in again to reload it.";
          tx.abort();return;
        }
        accounts.put({email:session.email,name:session.name,salt:session.salt,revision:session.revision+1,iv,ciphertext});
      };
      tx.oncomplete=resolve;tx.onabort=()=>reject(new Error(conflict || "Your changes could not be saved on this device."));
    });
    session.revision++;
  }
  return {
    async signup({name,email,password}){
      window.validateNewPassword(password);
      const salt=bytes(16), key=await keyFor(password,salt);
      const session={name,email,key,salt,revision:0};
      const notebook=initialNotebook();
      await persist(session,notebook,true);unlocked=session;await remember(session);return {name,email,notebook};
    },
    async login({email,password}){
      const record=await read(email);
      if(!record)throw new Error("No account on this device. Choose Sign up to get started.");
      const key=await keyFor(password,record.salt);
      let content;
      try{content=await crypto.subtle.decrypt({name:"AES-GCM",iv:record.iv},key,record.ciphertext);}
      catch{throw new Error("Check your email and password.");}
      unlocked={email,name:record.name,salt:record.salt,revision:record.revision,key};
      await remember(unlocked);
      return {name:record.name,email,notebook:JSON.parse(new TextDecoder().decode(content))};
    },
    async reset({email,password}){
      window.validateNewPassword(password);
      const saved=JSON.parse(sessionStorage.getItem(recoverySlot)||"null"),record=await read(email);
      if(!record||saved?.email!==email)throw new Error("Open Reset in the tab you last used to sign in.");
      const key=await crypto.subtle.importKey("jwk",saved.key,"AES-GCM",false,["decrypt"]);
      let content;
      try{content=await crypto.subtle.decrypt({name:"AES-GCM",iv:record.iv},key,record.ciphertext);}
      catch{throw new Error("Sign in on this device to update your password.");}
      const salt=bytes(16),nextKey=await keyFor(password,salt);
      await persist({email,name:record.name,salt,key:nextKey,revision:record.revision},JSON.parse(new TextDecoder().decode(content)));
      sessionStorage.removeItem(recoverySlot);unlocked=null;
    },
    async save(notebook){if(!unlocked)throw new Error("Sign in to save.");await persist(unlocked,notebook);},
    logout(){sessionStorage.removeItem(recoverySlot);unlocked=null;}
  };
};
