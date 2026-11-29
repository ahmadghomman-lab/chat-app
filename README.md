# Chat App — AI Dost ke saath

Standalone chat app jo kisi bhi free hosting (Render) par chal sakti hai.
Is mein wohi sab hai jo Muse wali Chat App mein tha: accounts, contacts,
1-to-1 chat, group chat, aur **AI Dost** — AI participant jo `@ai` likhne
par jawab deta hai aur quiz games bhi khelta hai.

This is a portable, self-contained version: **Node.js only, zero npm
dependencies**, data stored in one JSON file (`data/db.json`). No database
account, no API key needed anywhere.

---

## Kya kya hai / Features

- **Sign up / Login** — naam, username, password (password hashed hota hai)
- **Contacts** — username search karke add karo
- **1-to-1 chat** har contact ke saath
- **Group chat** — 6 ya zyada log, AI Dost ko bhi member bana sakte ho
- **AI Dost (AI participant)**
  - Uski apni alag chat hai — kuch bhi poochho, jawab milega
  - Kisi bhi chat mein **`@ai`** likh kar sawal poochho — AI participant ban kar jawab dega
  - Masalan: `@ai which cricket team is the best?`
- **Games** — `@ai game khelo` ya `@ai quiz shuru karo` likho to 5 sawalon ka
  quiz shuru ho jata hai: jawab ke liye `A`, `B`, `C` ya `D` bhejo, har sahi
  jawab par 1 point, explanation aur aakhir mein scoreboard
- **Mobile-first design** — phone par app jaisa lagta hai, home screen par
  bhi laga sakte ho (browser menu → "Add to Home screen")

### AI jawab kahan se deta hai?

AI ke jawab server ki taraf se aik **free, bina-key wali AI service
(Pollinations — text.pollinations.ai)** se aate hain. Koi paid API key ya
secret code mein nahi hai.

**Aik limit note:** free service ki rozana ki limit hoti hai aur kabhi kabhi
wo busy bhi ho jati hai. Us waqt AI Dost kuch aam sawalon (capitals, hisaab,
salam-dua, cricket ki aam maloomat) ke jawab apni built-in maloomat se de
deta hai, aur baqi sawalon par saaf bata deta hai ke service busy hai —
quiz game hamesha chalta hai kyunki uske sawal app ke andar hi hain.

---

## Apne computer par chalana / Run locally

1. Node.js (version 18 ya zyada) install hona chahiye — https://nodejs.org
2. Is folder mein terminal kholo aur likho:

```
npm start
```

3. Browser mein kholo: **http://localhost:3000**
4. Do accounts banao (do alag browsers / incognito windows use karo taake
   dono logins alag rahen), aik dusre ko username se search karke contact
   add karo, aur chat shuru karo.

Koi `npm install` ki zaroorat nahi — koi dependency hi nahi hai.

---

## Render par free deploy karna / Deploy on Render (free)

**Ye step tumhe khud karna hoga** kyunki is ke liye tumhara apna free
hosting account chahiye hota hai:

1. **GitHub account** banao (agar nahi hai) — https://github.com — free hai.
2. Is poore `chat-app-deploy` folder ko aik **nayi GitHub repository** mein
   upload kar do (GitHub website par "Upload files" se bhi ho jata hai).
3. **Render account** banao — https://render.com — "Get Started for Free",
   GitHub se sign in kar lo.
4. Render dashboard mein **New → Web Service** select karo, apni GitHub
   repository connect karo.
5. Render khud is folder ki `render.yaml` file parh lega. Agar settings
   khud bharni paren to ye rakho:
   - Runtime: **Node**
   - Build Command: `echo no build step needed`
   - Start Command: `npm start`
   - Plan: **Free**
6. **Create Web Service** dabao. 1–2 minute mein deploy ho jayega aur
   tumhe aik public link milega, jaisa: `https://chat-app-xxxx.onrender.com`

### Deploy ke baad

- **Wohi link kisi ko bhi bhej sakte ho** — jo bhi kholega, account bana
  kar tum se chat kar sakega. Yehi wo cheez hai jo Muse ke andar wali app
  nahi kar sakti thi.
- **APK:** link milne ke baad is web app ko Android APK mein wrap karna
  mumkin ho jata hai (masalan kisi free "website to APK" builder se, ya
  Android Studio mein aik saada WebView app bana kar). Bina public link ke
  APK ka koi faida nahi tha — pehle hosting, phir APK.
- **Free plan ki 2 baatein yaad rakho:**
  1. Render ka free server 15 minute khaali rehne par so jata hai — pehla
     kholne wala 30–50 second intezaar karega, phir sab theek chalta hai.
  2. Free plan mein data wali file (accounts, chats) server restart ya
     redeploy par reset ho sakti hai, kyunki free disk permanent nahi
     hoti. Roz marrah ki test chat ke liye theek hai; permanent data ke
     liye baad mein paid disk ya bahir ki database lagani hogi.

---

## Files

| File | Kaam |
|---|---|
| `server.js` | Poora server: API, login, chat, AI, quiz — sab kuch |
| `public/` | Mobile chat UI (HTML/CSS/JS) |
| `render.yaml` | Render deploy settings |
| `package.json` | Start command: `npm start` |
| `data/db.json` | Accounts, contacts, chats (khud banti hai, pehli dafa chalane par) |
