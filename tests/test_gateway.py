import unittest
from gateway import Policy, is_away

class TestPolicy(unittest.TestCase):
    def setUp(self):
        self.p = Policy(60, 300)
        self.n = 0
        self.p.snapshot({'seq':0,'terminals':[{'address':'box/t7','state':'live','status':{'state':'working'},'status_ms':100000}]},100)
    def change(self, state, t):
        self.n += 1
        self.p.event({'seq':self.n,'type':'status','terminal':'box/t7','data':{'status':{'state':state},'status_ms':t*1000}},t)
    def due(self,t,away=True):
        return list(self.p.due(t,away))
    def test_deferred_blocked(self):
        self.change('blocked',110)
        self.assertFalse(self.due(110,False))
        self.assertEqual(self.due(200)[0][1]['kind'],'blocked')
    def test_resolved(self):
        self.change('blocked',110); self.change('working',120)
        self.assertFalse(self.due(200))
    def test_long_turn(self):
        self.change('idle',165)
        self.assertEqual(self.due(165)[0][1]['duration'],65)
        self.change('done',166)
        self.assertEqual(self.due(166)[0][1]['at'],165)
        self.assertFalse(self.due(466))
    def test_short_turn(self):
        self.change('done',130); self.assertFalse(self.due(130))
    def test_disconnect(self):
        self.change('error',120); self.p.ready=False
        self.assertFalse(self.due(200))
        self.p.snapshot({'seq':0,'terminals':[{'address':'box/t7','state':'live','status':{'state':'working'},'status_ms':180000}]},200)
        self.assertFalse(self.due(201))
    def test_startup_no_done_flood(self):
        p=Policy(); p.snapshot({'seq':1,'terminals':[{'address':'t1','state':'live','status':{'state':'done'}},{'address':'t2','state':'live','status':{'state':'blocked'}}]},100)
        self.assertEqual([a for a,j in p.due(100,True)],['t2'])
    def test_repeated_status(self):
        self.change('blocked',110); self.p.pending.clear(); self.change('blocked',115)
        self.assertFalse(self.due(200))
    def test_working_blocked_working_done(self):
        self.change('blocked',120); self.change('working',150); self.change('done',165)
        self.assertEqual(self.due(165)[0][1]['duration'],65)
    def test_indefinite_attention(self):
        self.p.attention_ttl=0; self.change('blocked',110)
        self.assertEqual(self.due(90000)[0][1]['kind'],'blocked')
    def test_presence(self):
        self.assertFalse(is_away('auto',None,False,90))
        self.assertTrue(is_away('auto',90,False,90))
        self.assertTrue(is_away('auto',0,True,90))
        self.assertTrue(is_away('mobile',0,False,90))
        self.assertFalse(is_away('desktop',1000,True,90))
    def test_removed(self):
        self.change('blocked',110)
        self.p.event({'seq':2,'type':'removed','terminal':'box/t7','data':{}},120)
        self.assertFalse(self.due(200))

if __name__=='__main__': unittest.main()
