@IsTest
private class JscMigrateAccountsBatchTest {
    @testSetup
    static void makeData() {
        insert new List<Account>{ 
            new Account(Name = 'JSC Migrate 1'), 
            new Account(Name = 'JSC Migrate 2') 
        };
    }

    @IsTest
    static void migratesAllAccounts() {
        Test.startTest();
        Database.executeBatch(new JscMigrateAccountsBatch());
        Test.stopTest();

        // Description is a long text area and cannot be filtered
        List<Account> accounts = [SELECT Description FROM Account];
        System.Assert.areEqual(2, accounts.size(), 'number of accounts');
        for (Account acc : accounts) {
            System.Assert.areEqual('Migrated', acc.Description, 'account migrated');
        }
    }
}
