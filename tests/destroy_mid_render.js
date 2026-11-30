describe("Destroy mid-render", () => {
    let app;

    afterEach(function(){
        try { app.destructor(); } catch(e){}
    });

    // the reported bug: a jetapp widget destroyed while its initial render is still running
    it("silently no-ops when a jetapp widget is destroyed mid-render (widget.destructor())", async () => {
        let release;
        const gate = new Promise(r => { release = r; });

        class Slow extends jet.JetView {
            config(){ return gate.then(() => ({ template:"q" })); }
        }
        class MiniApp extends jet.JetApp {
            constructor(cfg){
                super(Object.assign({ router: jet.EmptyRouter, start:"/Slow", views:{ Slow } }, cfg));
            }
        }
        webix.protoUI({ name:"jet_miniapp", app: MiniApp }, webix.ui.jetapp);

        const unhandled = [];
        const onRej = e => { unhandled.push(e.reason); e.preventDefault(); };
        window.addEventListener("unhandledrejection", onRej);

        const ui = webix.ui({ view:"jet_miniapp", container:"sandbox" }); // fire-and-forget initial render
        ui.destructor();   // destroy the widget mid-render
        release();         // let the render finish, now on a destroyed slot

        await new Promise(r => setTimeout(r, 50));
        window.removeEventListener("unhandledrejection", onRej);

        // pre-fix: leaked "Uncaught (in promise) null"
        expect(unhandled.length).to.equal(0);
    });

    // a blocked navigation that rejects while an earlier render is still parked must not leak
    it("does not leak a benign rejection when a blocked navigation overlaps a parked render", async () => {
        let release;
        const gate = new Promise(r => { release = r; });

        class Table extends jet.JetView {
            config(){ return gate.then(() => ({ template:"t" })); }
        }
        app = new jet.JetApp({ router: jet.EmptyRouter, start:"/Table",
            views:{ Table, secret:{ template:"secret" } } });
        app.attachEvent("app:guard", url => url.indexOf("secret") === -1);

        const unhandled = [];
        const onRej = e => { unhandled.push(e.reason); e.preventDefault(); };
        window.addEventListener("unhandledrejection", onRej);

        app.render("sandbox");   // ready #1 parked on the gate
        app.show("/secret");     // ready #2 blocked -> rejects now, uncaught

        // ready #1 stays parked here; pre-fix ready #2's handler is queued behind it, so it leaks
        await new Promise(r => setTimeout(r, 50));
        window.removeEventListener("unhandledrejection", onRej);

        expect(unhandled.length).to.equal(0);

        release();   // let the parked render settle
    });

    // destroying a jetapp widget tears down its app, so no router.set()/app:route on a dead app
    it("does not touch the router after a jetapp widget is destroyed mid-render", async () => {
        let release;
        const gate = new Promise(r => { release = r; });

        class Slow extends jet.JetView {
            config(){ return gate.then(() => ({ template:"q" })); }
        }
        class MiniApp extends jet.JetApp {
            constructor(cfg){
                super(Object.assign({ router: jet.EmptyRouter, start:"/Slow", views:{ Slow } }, cfg));
            }
        }
        webix.protoUI({ name:"jet_miniapp2", app: MiniApp }, webix.ui.jetapp);

        const ui = webix.ui({ view:"jet_miniapp2", container:"sandbox" });
        app = ui.$app;   // let afterEach clean up

        let routeAfterDestroy = 0;
        let destroyed = false;
        ui.$app.attachEvent("app:route", () => { if (destroyed) routeAfterDestroy++; });

        destroyed = true;
        ui.destructor();   // shared destructor destroys the app
        release();         // render continuation would run on the dead app

        await new Promise(r => setTimeout(r, 50));

        // pre-fix: app still alive, so app:route fires
        expect(routeAfterDestroy).to.equal(0);
    });

    // an unknown container id must reject explicitly, before the ready chain is built,
    // so the rejection never mirrors onto this.ready and leaks
    it("rejects with an explicit error when render() gets an unknown container id", async () => {
        app = new jet.JetApp({ router: jet.EmptyRouter, start:"/x", views:{ x:{ template:"x" } } });

        const pending = app.render("no-such-container-id");

        // with the fix this.ready stays resolved; without it render() reassigns it to the
        // rejecting chain. the handler also keeps that case from leaking.
        let readyRejected = false;
        app.ready.then(null, () => { readyRejected = true; });

        let err = null;
        await pending.catch(e => { err = e; });
        await new Promise(r => setTimeout(r, 20));

        expect(err instanceof Error).to.equal(true);
        expect(readyRejected).to.equal(false);
    });

    // an app destroyed before its first render resolves must not mount stray UI
    it("does not stray-mount when the app is destroyed before its first render resolves", async () => {
        let release;
        const gate = new Promise(r => { release = r; });
        let mounted = false;

        class Slow extends jet.JetView {
            config(){ return gate.then(() => ({ template:"q" })); }
            init(){ mounted = true; }   // only runs if _render_final mounts
        }
        app = new jet.JetApp({ router: jet.EmptyRouter, start:"/Slow", views:{ Slow } });

        app.render("sandbox").catch(() => {});   // parked on the gate
        app.destructor();                        // destroy before config resolves
        release();                               // resume -> _render_final on the dead app

        await new Promise(r => setTimeout(r, 30));

        // pre-fix: app/_container still truthy on the orphaned view -> it mounts
        expect(mounted).to.equal(false);
    });

    // JetView.destructor must null app even for a view that never mounted (no _root),
    // so a resumed in-flight render is caught by the _render_final guard
    it("destructor clears app on a view that never mounted", () => {
        app = new jet.JetApp({ router: jet.EmptyRouter, start:"/x", views:{ x:{ template:"x" } } });

        const v = new jet.JetView(app, {});   // created, never rendered -> no _root
        v.destructor();

        expect(v.app).to.equal(null);
    });

    // a this.ui() child whose parent is destroyed before its config resolves must not mount
    it("does not stray-mount a this.ui() child destroyed with its parent", async () => {
        let release;
        const gate = new Promise(r => { release = r; });
        let childInit = false;

        class Child extends jet.JetView {
            config(){ return gate.then(() => ({ template:"c" })); }
            init(){ childInit = true; }   // runs only if the child mounts
        }
        class Parent extends jet.JetView {
            config(){ return { template:"p" }; }
            init(){ this.ui(Child); }      // child render parked on the gate
        }

        app = new jet.JetApp({ router: jet.EmptyRouter, start:"/Parent",
            views:{ Parent, Other:{ template:"other" } } });

        await app.render("sandbox");   // parent mounts, starts the child
        await app.show("/Other");      // parent destroyed, child with it
        release();                     // child config resolves on the dead child

        await new Promise(r => setTimeout(r, 30));

        expect(childInit).to.equal(false);
    });

});
